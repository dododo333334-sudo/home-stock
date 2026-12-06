#!/usr/bin/env bash
# Run the same checks locally and in CI. Exit non-zero if any check fails.
set -euo pipefail
cd "$(dirname "$0")/.."
python3 scripts/checks/dead_code.py .
