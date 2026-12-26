#!/bin/bash
# Builds tmp-clean into ${XDG_CACHE_HOME:-~/.cache}/tmp-clean/ when the binary is missing, older than its
# source or built from another copy of tmp-clean, then prints the binary's path. Needs Go.
set -euo pipefail
src=$(cd "$(dirname "$0")" && pwd -P)
out="${XDG_CACHE_HOME:-$HOME/.cache}/tmp-clean"
bin="$out/tmp-clean"
if [ -x "$bin" ] && [ "$(cat "$out/source" 2>/dev/null)" = "$src" ] &&
  [ -z "$(find "$src" \( -name '*.go' -o -name go.mod -o -name go.sum \) -newer "$bin" -print -quit)" ]; then
  echo "$bin"
  exit 0
fi
command -v go >/dev/null || { echo "tmp-clean: Go is not installed (https://go.dev/dl)" >&2; exit 1; }
mkdir -p "$out"
tmp=$(mktemp "$out/.build.XXXXXX")
trap 'rm -f "$tmp"' EXIT
(cd "$src" && go build -o "$tmp" .)
mv "$tmp" "$bin"
echo "$src" >"$out/source"
echo "$bin"
