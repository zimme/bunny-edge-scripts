#!/bin/sh
set -eu

REPO="${BUNNY_EDGE_SCRIPTS_REPO:-zimme/bunny-edge-scripts}"
VERSION="${BUNNY_EDGE_SCRIPTS_VERSION:-latest}"
INSTALL_DIR="${BUNNY_EDGE_SCRIPTS_INSTALL_DIR:-$HOME/.local/bin}"
VERIFY_ATTESTATION="${BUNNY_EDGE_SCRIPTS_VERIFY_ATTESTATION:-0}"

os=$(uname -s)
arch=$(uname -m)
case "$os/$arch" in
  Linux/x86_64) target="x86_64-unknown-linux-gnu" ;;
  Linux/aarch64|Linux/arm64) target="aarch64-unknown-linux-gnu" ;;
  Darwin/arm64) target="aarch64-apple-darwin" ;;
  *)
    echo "Unsupported platform: $os/$arch" >&2
    exit 1
    ;;
esac

asset="bunny-edge-scripts-${target}"
if [ "$VERSION" = "latest" ]; then
  base_url="https://github.com/${REPO}/releases/latest/download"
else
  base_url="https://github.com/${REPO}/releases/download/${VERSION}"
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

curl -fsSL "${base_url}/${asset}" -o "${tmp}/${asset}"
curl -fsSL "${base_url}/SHA256SUMS" -o "${tmp}/SHA256SUMS"

expected=$(awk -v name="$asset" '$2 == name { print $1 }' "${tmp}/SHA256SUMS")
if [ -z "$expected" ]; then
  echo "SHA256SUMS does not contain an entry for ${asset}" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "${tmp}/${asset}" | awk '{ print $1 }')
else
  actual=$(shasum -a 256 "${tmp}/${asset}" | awk '{ print $1 }')
fi

if [ "$actual" != "$expected" ]; then
  echo "Checksum mismatch for ${asset}" >&2
  exit 1
fi

if [ "$VERIFY_ATTESTATION" = "1" ]; then
  gh attestation verify "${tmp}/${asset}" --repo "$REPO"
fi

mkdir -p "$INSTALL_DIR"
install -m 0755 "${tmp}/${asset}" "${INSTALL_DIR}/bunny-edge-scripts"
echo "Installed bunny-edge-scripts to ${INSTALL_DIR}/bunny-edge-scripts"
