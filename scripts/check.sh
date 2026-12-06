#!/usr/bin/env bash
# Run the same checks locally and in CI. Exit non-zero if any check fails.
set -euo pipefail
cd "$(dirname "$0")/.."

python3 scripts/checks/dead_code.py .

# Rebuild Code.gs in a copy so the committed file is never overwritten.
tmp=$(mktemp -d "${TMPDIR:-/tmp}/home-stock-check.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/repo"
cp -a . "$tmp/repo/"
( cd "$tmp/repo" && node tools/build-code-gs.js )
if ! cmp -s Code.gs "$tmp/repo/Code.gs"; then
  echo "Code.gs is stale: run node tools/build-code-gs.js and commit Code.gs"
  exit 1
fi

# Headless Apps Script tests: node built-ins only (assert, fs, path, vm).
node tools/test-gas.js
