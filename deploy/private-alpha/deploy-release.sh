#!/usr/bin/env bash
# Operator entry point. No Git, builds, image acquisition or dependency startup.
set -euo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec node "$SCRIPT_DIR/../../server/scripts/verify-release-plan.cjs" "$@"
