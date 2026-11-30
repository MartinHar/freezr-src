#!/usr/bin/env bash
# Copies a finished release from this private repository to the public download
# repository and publishes it there as the latest release.
# Usage: scripts/publish-release.sh v0.1.0
set -euo pipefail

TAG="${1:?usage: scripts/publish-release.sh v<version>}"
PRIVATE="MartinHar/freezr-src"
PUBLIC="MartinHar/freezr"

dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT

gh release download "$TAG" -R "$PRIVATE" -D "$dir"
(cd "$dir" && shasum -a 256 -c SHA256SUMS.txt)
gh release view "$TAG" -R "$PRIVATE" --json body -q .body > "$dir/notes.md"

prerelease="--latest"
case "$TAG" in *-*) prerelease="--prerelease" ;; esac

# The public repository has no source code: the tag points at its own main branch.
gh release create "$TAG" -R "$PUBLIC" \
  --title "Freezr ${TAG#v}" \
  --notes-file "$dir/notes.md" \
  --target main \
  "$prerelease" \
  "$dir"/Freezr_* "$dir/SHA256SUMS.txt"

echo "Published: https://github.com/$PUBLIC/releases/tag/$TAG"
