#!/usr/bin/env bash

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
TEST_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/hoi4-backup-heartbeat-test.XXXXXX")"

cleanup() {
  case "$TEST_ROOT" in
    "${TMPDIR:-/tmp}"/hoi4-backup-heartbeat-test.*)
      [[ ! -d "$TEST_ROOT" || -L "$TEST_ROOT" ]] || rm -rf -- "$TEST_ROOT"
      ;;
    *)
      echo "Refusing to remove unexpected test directory: $TEST_ROOT" >&2
      exit 1
      ;;
  esac
}
trap cleanup EXIT INT TERM HUP

mkdir -p \
  "$TEST_ROOT/bin" \
  "$TEST_ROOT/project" \
  "$TEST_ROOT/history-source/analysis-results"
touch \
  "$TEST_ROOT/project/docker-compose.yml" \
  "$TEST_ROOT/project/docker-compose.private-alpha.yml" \
  "$TEST_ROOT/project/private.env"
printf '{}\n' > "$TEST_ROOT/history-source/recent-analyses.json"
printf '{}\n' > "$TEST_ROOT/history-source/shared-analyses.json"
printf 'fixture\n' > "$TEST_ROOT/history-source/analysis-results/result.json.gz"

cat > "$TEST_ROOT/bin/date" <<'FAKE_DATE'
#!/usr/bin/env bash
set -euo pipefail
if [[ "${1:-}" == '+%Y-%m-%d_%H%M%S' ]]; then
  printf '%s\n' "${FAKE_BACKUP_TIMESTAMP:?}"
  exit 0
fi
exec /usr/bin/date "$@"
FAKE_DATE

cat > "$TEST_ROOT/bin/docker" <<'FAKE_DOCKER'
#!/usr/bin/env bash
set -euo pipefail
arguments="$*"
printf '%s\n' "$arguments" >> "$FAKE_DOCKER_LOG"

if [[ "${1:-}" == container ]]; then
  if [[ "$arguments" == "container inspect --format {{.Id}} $FAKE_BACKEND_ID" ||
    "$arguments" == "container inspect --format {{.Id}} ${FAKE_BACKEND_ID:0:12}" ]]; then
    if [[ "${FAKE_BACKEND_DISCOVERY:-}" == nonexistent || -f "$FAKE_BACKEND_REMOVED" ]]; then
      exit 1
    fi
    if [[ "${FAKE_BACKEND_DISCOVERY:-}" == identity-mismatch ]]; then
      printf '%s\n' "$FAKE_OTHER_BACKEND_ID"
    else
      printf '%s\n' "$FAKE_BACKEND_ID"
    fi
    exit 0
  fi
  if [[ "$arguments" == "container stop $FAKE_BACKEND_ID" ]]; then
    printf 'stopped\n' > "$FAKE_BACKEND_STATE"
    [[ "${FAKE_DOCKER_FAIL:-}" != history-stop ]]
    exit 0
  fi
  if [[ "$arguments" == "container start $FAKE_BACKEND_ID" ]]; then
    if [[ "${FAKE_DOCKER_FAIL:-}" == history-start ]] ||
      [[ "${FAKE_DOCKER_FAIL:-}" == history-start-once && ! -f "$FAKE_START_ATTEMPT" ]]; then
      touch "$FAKE_START_ATTEMPT"
      exit 1
    fi
    if [[ "${FAKE_DOCKER_FAIL:-}" != history-not-running ]]; then
      printf 'running\n' > "$FAKE_BACKEND_STATE"
    fi
    exit 0
  fi
  if [[ "$arguments" == "container inspect --format {{.State.Running}} $FAKE_BACKEND_ID" ]]; then
    if [[ "$(<"$FAKE_BACKEND_STATE")" == running ]]; then
      printf 'true\n'
    else
      printf 'false\n'
    fi
    exit 0
  fi
  echo "Unexpected container lifecycle target or command." >&2
  exit 64
fi

if [[ "$arguments" == *'ps --all --quiet backend'* ]]; then
  if [[ "${FAKE_BACKEND_ID_MISSING:-false}" != true ]]; then
    case "${FAKE_BACKEND_DISCOVERY:-}" in
      multiple) printf '%s\n%s\n' "$FAKE_BACKEND_ID" "$FAKE_OTHER_BACKEND_ID" ;;
      space-separated) printf '%s %s\n' "$FAKE_BACKEND_ID" "$FAKE_OTHER_BACKEND_ID" ;;
      malformed) printf 'backend-name\n' ;;
      short-id) printf '%s\n' "${FAKE_BACKEND_ID:0:12}" ;;
      *) printf '%s\n' "$FAKE_BACKEND_ID" ;;
    esac
  fi
  exit 0
fi
if [[ "$arguments" == *'ps --status running --quiet backend'* ]]; then
  if [[ "$(<"$FAKE_BACKEND_STATE")" == running ]]; then
    printf '%s\n' "${FAKE_RUNNING_BACKEND_ID:-$FAKE_BACKEND_ID}"
  fi
  exit 0
fi
if [[ "$arguments" == *' stop backend'* ]]; then
  printf 'stopped\n' > "$FAKE_BACKEND_STATE"
  exit 0
fi
if [[ "$arguments" == *' start backend'* ]]; then
  # Model Compose's dependency start so the old implementation fails regression checks.
  printf 'running\n' > "$FAKE_MIGRATION_STATE"
  printf 'running\n' > "$FAKE_BACKEND_STATE"
  exit 0
fi
if [[ "$arguments" == *'pg_dump --format=custom'* ]]; then
  printf 'postgres dump fixture\n'
  exit 0
fi
if [[ "$arguments" == *'pg_restore --list'* ]]; then
  cat > /dev/null
  [[ "${FAKE_DOCKER_FAIL:-}" != postgres-validation ]]
  exit
fi
if [[ "$arguments" == *'cd /app/data && exec tar -czf - .'* ]]; then
  if [[ "${FAKE_DOCKER_FAIL:-}" == history-container-removed ]]; then
    touch "$FAKE_BACKEND_REMOVED"
    exit 1
  fi
  if [[ "${FAKE_DOCKER_FAIL:-}" == history-signal ]]; then
    kill -TERM "$PPID"
    exit 1
  fi
  if [[ "${FAKE_DOCKER_FAIL:-}" == history-archive ]]; then
    exit 1
  fi
  tar -czf - -C "$FAKE_HISTORY_SOURCE" .
  exit 0
fi
if [[ "$arguments" == *'validation_dir='* ]]; then
  cat > /dev/null
  printf '2\n'
  exit 0
fi

echo "Unexpected fake docker invocation." >&2
exit 64
FAKE_DOCKER

cat > "$TEST_ROOT/bin/heartbeat" <<'FAKE_HEARTBEAT'
#!/usr/bin/env bash
set -euo pipefail
printf '%s %s\n' "$1" "$2" >> "$FAKE_HEARTBEAT_LOG"
if [[ "$2" == analysis-history && "$(<"$FAKE_BACKEND_STATE")" != "${FAKE_EXPECTED_BACKEND_STATE:-running}" ]]; then
  echo 'Analysis-history heartbeat ran before backend restoration.' >&2
  exit 70
fi
if [[ "${FAKE_HEARTBEAT_FAIL:-false}" == true ]]; then
  exit 1
fi
FAKE_HEARTBEAT

case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*)
    cat > "$TEST_ROOT/bin/install" <<'TEST_INSTALL'
#!/usr/bin/env bash
set -euo pipefail
mkdir -p -- "${!#}"
TEST_INSTALL
    cat > "$TEST_ROOT/bin/chmod" <<'TEST_CHMOD'
#!/usr/bin/env bash
exit 0
TEST_CHMOD
    cat > "$TEST_ROOT/bin/flock" <<'TEST_FLOCK'
#!/usr/bin/env bash
exit 0
TEST_FLOCK
    ;;
esac

chmod +x "$TEST_ROOT/bin/"*
export PATH="$TEST_ROOT/bin:/usr/bin:$PATH"
export HOI4_PROJECT_DIR="$TEST_ROOT/project"
export HOI4_PRIVATE_ALPHA_ENV_FILE="$TEST_ROOT/project/private.env"
export HOI4_MONITOR_HEARTBEAT_BIN="$TEST_ROOT/bin/heartbeat"
export FAKE_HEARTBEAT_LOG="$TEST_ROOT/heartbeat.log"
export FAKE_BACKEND_STATE="$TEST_ROOT/backend.state"
export FAKE_HISTORY_SOURCE="$TEST_ROOT/history-source"
export FAKE_DOCKER_LOG="$TEST_ROOT/docker.log"
export FAKE_MIGRATION_STATE="$TEST_ROOT/migration.state"
export FAKE_START_ATTEMPT="$TEST_ROOT/start.attempt"
export FAKE_BACKEND_REMOVED="$TEST_ROOT/backend.removed"
export FAKE_BACKEND_ID="$(printf '%064d' 1)"
export FAKE_OTHER_BACKEND_ID="$(printf '%064d' 2)"
touch "$FAKE_HEARTBEAT_LOG" "$FAKE_DOCKER_LOG"
printf 'stopped\n' > "$FAKE_MIGRATION_STATE"

reset_history_case() {
  : > "$FAKE_DOCKER_LOG"
  printf '%s\n' "$1" > "$FAKE_BACKEND_STATE"
  printf 'stopped\n' > "$FAKE_MIGRATION_STATE"
  export FAKE_EXPECTED_BACKEND_STATE="$1"
}

assert_history_lifecycle() {
  local stops starts inspections
  stops="$(grep -Fxc "container stop $FAKE_BACKEND_ID" "$FAKE_DOCKER_LOG" || true)"
  starts="$(grep -Fxc "container start $FAKE_BACKEND_ID" "$FAKE_DOCKER_LOG" || true)"
  inspections="$(grep -Fxc "container inspect --format {{.State.Running}} $FAKE_BACKEND_ID" "$FAKE_DOCKER_LOG" || true)"
  if [[ "$(<"$FAKE_MIGRATION_STATE")" != stopped ]]; then
    echo "Backup started the migration dependency." >&2
    exit 1
  fi
  if [[ "$stops" -ne "$1" || "$starts" -ne "$2" || "$inspections" -ne "$3" ]]; then
    echo "Unexpected backend lifecycle counts: stop=$stops start=$starts inspect=$inspections." >&2
    exit 1
  fi
  if grep -Eq ' (start|stop) backend$| restart | up ' "$FAKE_DOCKER_LOG"; then
    echo "Backup invoked a dependency-aware or recreating lifecycle command." >&2
    exit 1
  fi
}

assert_failed_history_cleanup() {
  [[ -z "$(find "$HOI4_ANALYSIS_HISTORY_BACKUP_DIR" -maxdepth 1 -type f ! -name .backup.lock -print)" ]]
  [[ "$(grep -c '^success analysis-history$' "$FAKE_HEARTBEAT_LOG")" -eq "$history_heartbeat_count" ]]
}

export HOI4_POSTGRES_BACKUP_DIR="$TEST_ROOT/postgres-success"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_023000'
"$DEPLOY_DIR/backup-postgres.sh" > "$TEST_ROOT/postgres-success.out" 2> "$TEST_ROOT/postgres-success.err"
grep -Fxq 'success postgres' "$FAKE_HEARTBEAT_LOG"
test -s "$HOI4_POSTGRES_BACKUP_DIR/hoi4_2026-09-18_023000.dump"
test -s "$HOI4_POSTGRES_BACKUP_DIR/hoi4_2026-09-18_023000.dump.sha256"

postgres_heartbeat_count="$(grep -c '^success postgres$' "$FAKE_HEARTBEAT_LOG")"
export HOI4_POSTGRES_BACKUP_DIR="$TEST_ROOT/postgres-failure"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_023100'
export FAKE_DOCKER_FAIL=postgres-validation
if "$DEPLOY_DIR/backup-postgres.sh" > /dev/null 2> "$TEST_ROOT/postgres-failure.err"; then
  echo "A failed PostgreSQL validation unexpectedly succeeded." >&2
  exit 1
fi
unset FAKE_DOCKER_FAIL
if [[ "$(grep -c '^success postgres$' "$FAKE_HEARTBEAT_LOG")" -ne "$postgres_heartbeat_count" ]]; then
  echo "A failed PostgreSQL backup emitted a success heartbeat." >&2
  exit 1
fi

export HOI4_POSTGRES_BACKUP_DIR="$TEST_ROOT/postgres-heartbeat-failure"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_023200'
export FAKE_HEARTBEAT_FAIL=true
"$DEPLOY_DIR/backup-postgres.sh" > /dev/null 2> "$TEST_ROOT/postgres-heartbeat-failure.err"
unset FAKE_HEARTBEAT_FAIL
grep -Fq 'backup succeeded, but its monitoring heartbeat failed' "$TEST_ROOT/postgres-heartbeat-failure.err"

reset_history_case running
export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-success"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_024000'
"$DEPLOY_DIR/backup-analysis-history.sh" > "$TEST_ROOT/history-success.out" 2> "$TEST_ROOT/history-success.err"
grep -Fxq 'success analysis-history' "$FAKE_HEARTBEAT_LOG"
grep -Fxq 'running' "$FAKE_BACKEND_STATE"
assert_history_lifecycle 1 1 1
test -s "$HOI4_ANALYSIS_HISTORY_BACKUP_DIR/analysis-history_2026-09-18_024000.tar.gz"
test -s "$HOI4_ANALYSIS_HISTORY_BACKUP_DIR/analysis-history_2026-09-18_024000.tar.gz.sha256"
(
  cd -- "$HOI4_ANALYSIS_HISTORY_BACKUP_DIR"
  sha256sum -c analysis-history_2026-09-18_024000.tar.gz.sha256 > /dev/null
)

history_heartbeat_count="$(grep -c '^success analysis-history$' "$FAKE_HEARTBEAT_LOG")"
reset_history_case running
export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-failure"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_024100'
export FAKE_DOCKER_FAIL=history-archive
if "$DEPLOY_DIR/backup-analysis-history.sh" > /dev/null 2> "$TEST_ROOT/history-failure.err"; then
  echo "A failed analysis-history archive unexpectedly succeeded." >&2
  exit 1
fi
unset FAKE_DOCKER_FAIL
grep -Fxq 'running' "$FAKE_BACKEND_STATE"
assert_history_lifecycle 1 1 1
assert_failed_history_cleanup
if [[ "$(grep -c '^success analysis-history$' "$FAKE_HEARTBEAT_LOG")" -ne "$history_heartbeat_count" ]]; then
  echo "A failed analysis-history backup emitted a success heartbeat." >&2
  exit 1
fi

reset_history_case running
export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-heartbeat-failure"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_024200'
export FAKE_HEARTBEAT_FAIL=true
"$DEPLOY_DIR/backup-analysis-history.sh" > /dev/null 2> "$TEST_ROOT/history-heartbeat-failure.err"
unset FAKE_HEARTBEAT_FAIL
grep -Fxq 'running' "$FAKE_BACKEND_STATE"
grep -Fq 'backup succeeded, but its monitoring heartbeat failed' "$TEST_ROOT/history-heartbeat-failure.err"
assert_history_lifecycle 1 1 1

reset_history_case stopped
export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-pre-stopped"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_024300'
"$DEPLOY_DIR/backup-analysis-history.sh" > /dev/null 2> "$TEST_ROOT/history-pre-stopped.err"
grep -Fxq 'stopped' "$FAKE_BACKEND_STATE"
assert_history_lifecycle 0 0 0
test -s "$HOI4_ANALYSIS_HISTORY_BACKUP_DIR/analysis-history_2026-09-18_024300.tar.gz.sha256"

history_heartbeat_count="$(grep -c '^success analysis-history$' "$FAKE_HEARTBEAT_LOG")"
reset_history_case stopped
export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-pre-stopped-failure"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_024400'
export FAKE_DOCKER_FAIL=history-archive
if "$DEPLOY_DIR/backup-analysis-history.sh" > /dev/null 2> "$TEST_ROOT/history-pre-stopped-failure.err"; then
  echo "A failed pre-stopped history backup unexpectedly succeeded." >&2
  exit 1
fi
unset FAKE_DOCKER_FAIL
grep -Fxq 'stopped' "$FAKE_BACKEND_STATE"
assert_history_lifecycle 0 0 0
assert_failed_history_cleanup

reset_history_case running
export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-retry-restoration"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_024500'
export FAKE_DOCKER_FAIL=history-start-once
if "$DEPLOY_DIR/backup-analysis-history.sh" > /dev/null 2> "$TEST_ROOT/history-retry-restoration.err"; then
  echo "A failed initial backend restoration unexpectedly succeeded." >&2
  exit 1
fi
unset FAKE_DOCKER_FAIL
grep -Fxq 'running' "$FAKE_BACKEND_STATE"
assert_history_lifecycle 1 2 1
assert_failed_history_cleanup

reset_history_case running
export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-restoration-failure"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_024600'
export FAKE_DOCKER_FAIL=history-start
if "$DEPLOY_DIR/backup-analysis-history.sh" > /dev/null 2> "$TEST_ROOT/history-restoration-failure.err"; then
  echo "A failed backend restoration unexpectedly succeeded." >&2
  exit 1
fi
unset FAKE_DOCKER_FAIL
grep -Fxq 'stopped' "$FAKE_BACKEND_STATE"
grep -Fq "Failed to restore the backend's prior running state." "$TEST_ROOT/history-restoration-failure.err"
assert_history_lifecycle 1 2 0
assert_failed_history_cleanup

reset_history_case running
export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-not-running"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_024700'
export FAKE_DOCKER_FAIL=history-not-running
if "$DEPLOY_DIR/backup-analysis-history.sh" > /dev/null 2> "$TEST_ROOT/history-not-running.err"; then
  echo "A backend that remained stopped unexpectedly passed restoration." >&2
  exit 1
fi
unset FAKE_DOCKER_FAIL
grep -Fxq 'stopped' "$FAKE_BACKEND_STATE"
grep -Fq 'Backend did not return to the running state.' "$TEST_ROOT/history-not-running.err"
assert_history_lifecycle 1 2 2
assert_failed_history_cleanup

reset_history_case running
export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-missing-id"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_024800'
export FAKE_BACKEND_ID_MISSING=true
if "$DEPLOY_DIR/backup-analysis-history.sh" > /dev/null 2> "$TEST_ROOT/history-missing-id.err"; then
  echo "A running backend without a captured ID unexpectedly passed backup." >&2
  exit 1
fi
unset FAKE_BACKEND_ID_MISSING
grep -Fxq 'running' "$FAKE_BACKEND_STATE"
assert_history_lifecycle 0 0 0
assert_failed_history_cleanup

for invalid_discovery in multiple space-separated malformed nonexistent identity-mismatch; do
  reset_history_case running
  export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-invalid-$invalid_discovery"
  export FAKE_BACKUP_TIMESTAMP='2026-09-18_024810'
  export FAKE_BACKEND_DISCOVERY="$invalid_discovery"
  if "$DEPLOY_DIR/backup-analysis-history.sh" > /dev/null 2> "$TEST_ROOT/history-invalid-$invalid_discovery.err"; then
    echo "Invalid backend discovery ($invalid_discovery) unexpectedly passed backup." >&2
    exit 1
  fi
  unset FAKE_BACKEND_DISCOVERY
  grep -Fxq 'running' "$FAKE_BACKEND_STATE"
  assert_history_lifecycle 0 0 0
  assert_failed_history_cleanup
done

reset_history_case running
export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-running-id-mismatch"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_024820'
export FAKE_RUNNING_BACKEND_ID="$FAKE_OTHER_BACKEND_ID"
if "$DEPLOY_DIR/backup-analysis-history.sh" > /dev/null 2> "$TEST_ROOT/history-running-id-mismatch.err"; then
  echo "A replacement running backend unexpectedly passed backup." >&2
  exit 1
fi
unset FAKE_RUNNING_BACKEND_ID
grep -Fxq 'running' "$FAKE_BACKEND_STATE"
assert_history_lifecycle 0 0 0
assert_failed_history_cleanup

reset_history_case running
export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-short-id"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_024830'
export FAKE_BACKEND_DISCOVERY=short-id
"$DEPLOY_DIR/backup-analysis-history.sh" > /dev/null 2> "$TEST_ROOT/history-short-id.err"
unset FAKE_BACKEND_DISCOVERY
grep -Fxq 'running' "$FAKE_BACKEND_STATE"
assert_history_lifecycle 1 1 1
history_heartbeat_count="$(grep -c '^success analysis-history$' "$FAKE_HEARTBEAT_LOG")"

reset_history_case running
export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-container-removed"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_024840'
export FAKE_DOCKER_FAIL=history-container-removed
if "$DEPLOY_DIR/backup-analysis-history.sh" > /dev/null 2> "$TEST_ROOT/history-container-removed.err"; then
  echo "A removed backend unexpectedly passed restoration." >&2
  exit 1
fi
unset FAKE_DOCKER_FAIL
grep -Fxq 'stopped' "$FAKE_BACKEND_STATE"
grep -Fq "Failed to restore the backend's prior running state." "$TEST_ROOT/history-container-removed.err"
assert_history_lifecycle 1 0 0
assert_failed_history_cleanup
# The simulated container removal applies only to the preceding case.
rm -- "$FAKE_BACKEND_REMOVED"

reset_history_case running
export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-signal"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_024900'
export FAKE_DOCKER_FAIL=history-signal
signal_status=0
"$DEPLOY_DIR/backup-analysis-history.sh" > /dev/null 2> "$TEST_ROOT/history-signal.err" || signal_status=$?
unset FAKE_DOCKER_FAIL
[[ "$signal_status" -eq 143 ]]
grep -Fxq 'running' "$FAKE_BACKEND_STATE"
assert_history_lifecycle 1 1 1
assert_failed_history_cleanup

reset_history_case running
export HOI4_ANALYSIS_HISTORY_BACKUP_DIR="$TEST_ROOT/history-stop-failure"
export FAKE_BACKUP_TIMESTAMP='2026-09-18_025000'
export FAKE_DOCKER_FAIL=history-stop
if "$DEPLOY_DIR/backup-analysis-history.sh" > /dev/null 2> "$TEST_ROOT/history-stop-failure.err"; then
  echo "A failed backend stop unexpectedly passed backup." >&2
  exit 1
fi
unset FAKE_DOCKER_FAIL
grep -Fxq 'running' "$FAKE_BACKEND_STATE"
assert_history_lifecycle 1 1 1
assert_failed_history_cleanup

echo "backup heartbeat integration tests: PASS"
