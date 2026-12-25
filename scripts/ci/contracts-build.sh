#!/usr/bin/env bash
# Builds doppel-policy and doppel-registry inside the pinned stellar-cli image (SEP-58).
#
# Usage: scripts/ci/contracts-build.sh <out-dir>
#
# Without SOURCE_REPO the build adds no meta, so it reproduces the bytes deployed today.
# With SOURCE_REPO it embeds SEP-58 (bldimg, bldopt, source_sha256, source_uri) and
# SEP-55 (source_repo, home_domain) meta, which a verifier replays in the same order.
#
# Env:
#   BLDIMG          image pinned by single-arch digest (default: stellar-cli 30.1.0, rust 1.100.1, amd64)
#   PLATFORM        docker platform of BLDIMG (default: linux/amd64)
#   PACKAGES        packages to build (default: "doppel-policy doppel-registry")
#   VERSION         if set, outputs are named <pkg>_v<VERSION>.wasm (Stellar Registry asset convention);
#                   otherwise <pkg_with_underscores>.wasm, as cargo names them
#   SOURCE_REPO     github:<owner>/<repo>; turns on source meta
#   SOURCE_URI      https URL the source archive will be served from (required with SOURCE_REPO)
#   HOME_DOMAIN     optional SEP-55 home_domain
#   ARCHIVE_NAME    source archive file name (default: doppel-contracts-src[-v<VERSION>].tar.gz)
#   CARGO_BUILD_JOBS  optional, passed to the container to cap memory on small machines (bytes unaffected)
set -euo pipefail

BLDIMG="${BLDIMG:-docker.io/stellar/stellar-cli@sha256:e52b73bd1ddd4509663ce0ce9f962801361076af62e6a474dab2f271f49c6ca5}"
PLATFORM="${PLATFORM:-linux/amd64}"
PACKAGES="${PACKAGES:-doppel-policy doppel-registry}"
VERSION="${VERSION:-}"
SOURCE_REPO="${SOURCE_REPO:-}"
SOURCE_URI="${SOURCE_URI:-}"
HOME_DOMAIN="${HOME_DOMAIN:-}"
ARCHIVE_NAME="${ARCHIVE_NAME:-doppel-contracts-src${VERSION:+-v$VERSION}.tar.gz}"

out="${1:?usage: contracts-build.sh <out-dir>}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
mkdir -p "$out"
out="$(cd "$out" && pwd)"

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

# The verify plugin only default-trusts docker.io/stellar/stellar-cli@sha256:<digest>, with no tag.
[[ "$BLDIMG" =~ ^[^@[:space:]]+/[^@[:space:]]+@sha256:[0-9a-f]{64}$ ]] || { echo "BLDIMG must be pinned by digest: $BLDIMG" >&2; exit 1; }
if [[ -n "$SOURCE_REPO" ]]; then
  [[ "$SOURCE_REPO" =~ ^github:[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "SOURCE_REPO must be github:<owner>/<repo>" >&2; exit 1; }
  [[ "$SOURCE_URI" =~ ^https://[^[:space:]]+$ ]] || { echo "SOURCE_URI must be an https URL" >&2; exit 1; }
fi

# Reproducible archive of the committed contracts tree (one top-level dir, normalized mtimes and owners).
# The CLI refuses a dirty tree, so the archive is always a committed state.
(cd "$root/contracts" && stellar contract build archive --quiet -o "$out/$ARCHIVE_NAME")
src_sha="$(sha256 "$out/$ARCHIVE_NAME")"
echo "source archive: $ARCHIVE_NAME sha256=$src_sha"

work="$(mktemp -d)"
src=""
# target/ is written by the image's uid, which may differ from the runner's, so the image removes it.
cleanup() {
  if [[ -n "$src" && -d "$src/target" ]]; then
    docker run --rm --platform "$PLATFORM" -v "$src:/source" --entrypoint rm "$BLDIMG" -rf /source/target >/dev/null 2>&1 || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT
tar -xzf "$out/$ARCHIVE_NAME" -C "$work"
dirs=("$work"/*/)
[[ ${#dirs[@]} -eq 1 ]] || { echo "archive must hold exactly one top-level directory" >&2; exit 1; }
src="${dirs[0]%/}"
# The image runs as uid 1000; let it write target/ into the bind mount whatever the host uid is.
chmod -R a+rwX "$src"

docker pull --quiet --platform "$PLATFORM" "$BLDIMG" >/dev/null
# Pin the image's own toolchain so a rust-toolchain file in the source cannot switch it (SEP-58).
toolchain="$(docker run --rm --platform "$PLATFORM" --entrypoint rustup "$BLDIMG" default | cut -d' ' -f1)"
echo "image toolchain: $toolchain"
jobs=()
[[ -n "${CARGO_BUILD_JOBS:-}" ]] && jobs=(-e "CARGO_BUILD_JOBS=$CARGO_BUILD_JOBS")

for pkg in $PACKAGES; do
  flags=(--locked "--package=$pkg")
  meta=()
  if [[ -n "$SOURCE_REPO" ]]; then
    meta+=(--meta "bldimg=$BLDIMG")
    for f in "${flags[@]}"; do meta+=(--meta "bldopt=$f"); done
    meta+=(--meta "source_sha256=$src_sha" --meta "source_uri=$SOURCE_URI" --meta "source_repo=$SOURCE_REPO")
    [[ -n "$HOME_DOMAIN" ]] && meta+=(--meta "home_domain=$HOME_DOMAIN")
  fi
  docker run --rm --platform "$PLATFORM" -v "$src:/source" -e "RUSTUP_TOOLCHAIN=$toolchain" ${jobs[@]+"${jobs[@]}"} \
    "$BLDIMG" contract build "${flags[@]}" ${meta[@]+"${meta[@]}"}
  wasm="$src/target/wasm32v1-none/release/${pkg//-/_}.wasm"
  # Versioned: <package>_v<version>.wasm, which registry-publish-assets maps to <prefix><package>.
  if [[ -n "$VERSION" ]]; then dest="$out/${pkg}_v$VERSION.wasm"; else dest="$out/${pkg//-/_}.wasm"; fi
  cp "$wasm" "$dest"
  echo "$pkg: $(basename "$dest") sha256=$(sha256 "$dest")"
done

(cd "$out" && for f in *.wasm "$ARCHIVE_NAME"; do echo "$(sha256 "$f")  $f"; done) > "$out/SHA256SUMS"
