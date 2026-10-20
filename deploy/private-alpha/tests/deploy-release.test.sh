#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec node --test \
  "$SCRIPT_DIR/../../../server/scripts/verify-release-plan.test.cjs" \
  "$SCRIPT_DIR/../../../server/scripts/release-hardening.test.cjs" \
  "$SCRIPT_DIR/../../../server/scripts/release-image-identity.test.cjs"
