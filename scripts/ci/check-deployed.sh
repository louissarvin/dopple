#!/usr/bin/env bash
# Checks the canonical testnet contracts against this repository.
#
# Usage: scripts/ci/check-deployed.sh <plain-build-dir>
#
# For each contract in deployments/testnet.json: fetch the deployed wasm by id and require the
# recorded hash. If the wasm records SEP-58 source meta, rebuild it from its published archive
# (sep58-verify.sh). If not (deployments before the verified-source release), require that the
# plain build of this commit in <plain-build-dir> (scripts/ci/contracts-build.sh) is byte-identical.
# A wasm with build meta (bldimg) but no source_uri is rebuilt from this commit's archive in
# <plain-build-dir> with its meta replayed. While a timelocked upgrade is pending
# (.contracts.<c>.pendingUpgrade), the proposed wasm, fetched by hash, must rebuild from this commit.
set -euo pipefail

plain="${1:?usage: check-deployed.sh <plain-build-dir>}"
here="$(cd "$(dirname "$0")" && pwd)"
deployments="$here/../../deployments/testnet.json"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
fetch() {
  for i in 1 2 3; do
    stellar contract fetch --id "$1" --network testnet -o "$2" 2>/dev/null && return 0
    sleep $((i * 5))
  done
  echo "could not fetch $1 from testnet" >&2
  return 1
}

archive="$plain/doppel-contracts-src.tar.gz"
meta_of() { stellar contract info meta --wasm "$1" --output json | jq -r --arg k "$2" '[.[].sc_meta_v0 | select(.key == $k) | .val][0] // empty'; }
# Rebuilds a wasm that records build meta from this commit's source archive.
from_commit() { [[ -f "$archive" ]] || { echo "no source archive at $archive" >&2; return 1; }; ALLOW_NO_SOURCE_SHA=1 "$here/sep58-verify.sh" "$1" "$archive"; }

status=0
for c in policy registry; do
  id="$(jq -r --arg c "$c" '.contracts[$c].id' "$deployments")"
  want="$(jq -r --arg c "$c" '.contracts[$c].wasmSha256' "$deployments")"
  wasm="$work/doppel_$c.wasm"
  fetch "$id" "$wasm"
  onchain="$(sha256 "$wasm")"
  if [[ "$onchain" != "$want" ]]; then
    echo "FAIL doppel-$c: $id runs $onchain, deployments/testnet.json says $want" >&2
    status=1
    continue
  fi
  pending="$(jq -r --arg c "$c" '.contracts[$c].pendingUpgrade.wasmSha256 // empty' "$deployments")"
  if [[ -n "$pending" ]]; then
    next="$work/doppel_${c}_pending.wasm"
    stellar contract fetch --wasm-hash "$pending" --network testnet -o "$next" 2>/dev/null || { echo "FAIL doppel-$c: proposed wasm $pending not on testnet" >&2; status=1; continue; }
    if [[ -n "$(meta_of "$next" bldimg)" ]] && from_commit "$next"; then
      echo "ok   doppel-$c $onchain live; proposed upgrade $pending rebuilds from this commit"
    else
      echo "FAIL doppel-$c: proposed upgrade $pending does not rebuild from this commit" >&2
      status=1
    fi
    continue
  fi
  source_uri="$(meta_of "$wasm" source_uri)"
  if [[ -z "$source_uri" && -n "$(meta_of "$wasm" bldimg)" ]]; then
    if from_commit "$wasm"; then echo "ok   doppel-$c $onchain rebuilt from this commit with its recorded meta"; else status=1; fi
  elif [[ -n "$source_uri" ]]; then
    [[ "$source_uri" =~ ^https:// ]] || { echo "FAIL doppel-$c: source_uri is not https: $source_uri" >&2; status=1; continue; }
    curl -fsSL --retry 3 -o "$work/src-$c.tar.gz" "$source_uri"
    if "$here/sep58-verify.sh" "$wasm" "$work/src-$c.tar.gz"; then
      echo "ok   doppel-$c $onchain rebuilt from $source_uri"
    else
      status=1
    fi
  else
    got="$(sha256 "$plain/doppel_$c.wasm")"
    if [[ "$got" == "$onchain" ]]; then
      echo "ok   doppel-$c $onchain (no source meta; this commit builds the same bytes)"
    else
      echo "FAIL doppel-$c: this commit builds $got, testnet runs $onchain. Redeploy and update deployments/testnet.json, or revert the contract change." >&2
      status=1
    fi
  fi
done
exit $status
