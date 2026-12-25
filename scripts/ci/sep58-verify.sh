#!/usr/bin/env bash
# Rebuilds a wasm from nothing but its own SEP-58 meta and source archive, then byte-compares
# (SEP-58 Appendix A). Same replay rules as stellar-contract-verify, without its 0700 source
# tree, which a uid-1000 image cannot read on a Linux host.
#
# Usage: scripts/ci/sep58-verify.sh <wasm> <source-archive>
# Env: PLATFORM          optional docker platform for the recorded bldimg (e.g. linux/amd64 on Apple silicon)
#      ALLOW_NO_SOURCE_SHA  1 accepts a wasm that records build meta but no source_sha256 (a build of a
#                        repository commit, not of a published archive); a recorded source_sha256 must still match
#      CARGO_BUILD_JOBS  optional, passed to the container to cap memory (bytes unaffected)
set -euo pipefail

wasm="${1:?usage: sep58-verify.sh <wasm> <source-archive>}"
archive="${2:?usage: sep58-verify.sh <wasm> <source-archive>}"
platform=()
[[ -n "${PLATFORM:-}" ]] && platform=(--platform "$PLATFORM")
jobs=()
[[ -n "${CARGO_BUILD_JOBS:-}" ]] && jobs=(-e "CARGO_BUILD_JOBS=$CARGO_BUILD_JOBS")

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }
die() { echo "sep58-verify: $*" >&2; exit 1; }

meta_json="$(stellar contract info meta --wasm "$wasm" --output json)"
# The CLI writes cliver and then every --meta into its own section, after the SDK's, so the
# entries after cliver are exactly what the original build passed. Replay them in order.
replay="$(jq -r 'map(.sc_meta_v0) | (map(.key) | index("cliver")) as $i
  | if $i == null then error("no cliver entry") else .[$i+1:][] | "\(.key)=\(.val)" end' <<<"$meta_json")"
field() { jq -r --arg k "$1" '[.[].sc_meta_v0 | select(.key == $k) | .val][0] // empty' <<<"$meta_json"; }

bldimg="$(field bldimg)"
source_sha256="$(field source_sha256)"
[[ "$bldimg" =~ ^[^@[:space:]]+/[^@[:space:]]+@sha256:[0-9a-f]{64}$ ]] || die "bldimg missing or not digest-pinned: '$bldimg'"
if [[ -z "$source_sha256" && "${ALLOW_NO_SOURCE_SHA:-}" == 1 ]]; then
  echo "no source_sha256 recorded; rebuilding from the given archive"
else
  [[ "$source_sha256" =~ ^[0-9a-f]{64}$ ]] || die "source_sha256 missing or malformed"
  [[ "$(sha256 "$archive")" == "$source_sha256" ]] || die "archive sha256 does not match recorded source_sha256"
fi

args=() flags=() meta=() pkg=""
while IFS= read -r kv; do
  [[ -z "$kv" ]] && continue
  k="${kv%%=*}" v="${kv#*=}"
  meta+=(--meta "$kv")
  case "$k" in
    bldarg) args+=("$v") ;;
    bldopt)
      # Replayed flags reach the CLI verbatim, so only accept build flags (SEP-58 security concerns).
      case "$v" in
        --locked | --no-default-features | --all-features) flags+=("$v") ;;
        --package=*) flags+=("$v"); pkg="${v#--package=}" ;;
        --features=* | --profile=* | --manifest-path=* | --optimize=*) flags+=("$v") ;;
        --meta=*) ;;
        *) die "refusing to replay bldopt '$v'" ;;
      esac ;;
  esac
done <<<"$replay"
[[ ${#args[@]} -gt 0 ]] && die "refusing custom bldarg entries"
args=(contract build)
[[ " ${flags[*]-} " == *" --locked "* ]] || flags=(--locked ${flags[@]+"${flags[@]}"})

work="$(mktemp -d)"
src=""
# target/ is written by the image's uid, which may differ from the runner's, so the image removes it.
cleanup() {
  if [[ -n "$src" && -d "$src/target" ]]; then
    docker run --rm ${platform[@]+"${platform[@]}"} -v "$src:/source" --entrypoint rm "$bldimg" -rf /source/target >/dev/null 2>&1 || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT
tar -xzf "$archive" -C "$work"
dirs=("$work"/*/)
[[ ${#dirs[@]} -eq 1 ]] || die "archive must hold exactly one top-level directory"
src="${dirs[0]%/}"
[[ -z "$(find "$src" -name '*.wasm' -path '*/release/*' -print -quit)" ]] || die "archive ships pre-built release wasm"
chmod -R a+rwX "$src"

docker pull --quiet ${platform[@]+"${platform[@]}"} "$bldimg" >/dev/null
toolchain="$(docker run --rm ${platform[@]+"${platform[@]}"} --entrypoint rustup "$bldimg" default | cut -d' ' -f1)"
echo "rebuild: $bldimg (toolchain $toolchain) ${args[*]} ${flags[*]}"
docker run --rm ${platform[@]+"${platform[@]}"} -v "$src:/source" -e "RUSTUP_TOOLCHAIN=$toolchain" ${jobs[@]+"${jobs[@]}"} \
  "$bldimg" "${args[@]}" "${flags[@]}" "${meta[@]}"

if [[ -n "$pkg" ]]; then
  rebuilt="$src/target/wasm32v1-none/release/${pkg//-/_}.wasm"
else
  found=("$src"/target/wasm32v1-none/release/*.wasm)
  [[ ${#found[@]} -eq 1 ]] || die "several wasm rebuilt and no --package recorded"
  rebuilt="${found[0]}"
fi
want="$(sha256 "$wasm")" got="$(sha256 "$rebuilt")"
[[ "$want" == "$got" ]] || die "MISMATCH original $want, rebuilt $got"
echo "Verified: $(basename "$wasm") sha256=$want"
