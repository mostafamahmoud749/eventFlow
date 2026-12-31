#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
COMPOSE_FILE="$BACKEND_DIR/docker-compose.loadtest.yml"
COMPOSE_NETWORK="eventflow-loadtest-net"
RESULTS_DIR="$SCRIPT_DIR/results"
FIXTURES_PATH="${FIXTURES_PATH:-$SCRIPT_DIR/.fixtures.json}"

LOADTEST_DB_URL="${DATABASE_URL:-postgresql://eventflow_loadtest:eventflow_loadtest@127.0.0.1:5433/eventflow_loadtest}"
LOADTEST_REDIS_URL="${REDIS_URL:-redis://127.0.0.1:6380}"
LOADTEST_JWT_SECRET="${JWT_SECRET:-${LOADTEST_JWT_SECRET:-eventflow-loadtest-jwt-secret-key-0123456789}}"
API_HOST_URL="http://127.0.0.1:3002"
API_CONTAINER_URL="http://api:3001"
K6_IMAGE="${K6_IMAGE:-grafana/k6:latest}"

STAMPEDE_SEATS="${STAMPEDE_SEATS:-50}"
JOURNEY_EVENTS="${JOURNEY_EVENTS:-6}"
THINK_TIME_SCALE="${THINK_TIME_SCALE:-1}"
KEEP_UP="${KEEP_UP:-0}"
SKIP_BUILD="${SKIP_BUILD:-0}"
SKIP_SETUP="${SKIP_SETUP:-0}"
USE_LOCAL_K6="${USE_LOCAL_K6:-0}"

USER_VUS="${VUS:-}"
USER_USERS="${USERS:-}"
USER_DURATION="${DURATION:-}"

usage() {
  cat <<'EOF'
Usage: ./loadtest/run.sh <scenario>

Scenarios:
  journey    Whole-platform realistic multi-persona k6 journey (browse, hold, retry, bookings, organizer)
  stampede   High-contention hot-seat ticket drop k6 burst + idempotency stress
  auth       Auth register / me / single-use refresh rotation / login / logout k6 flow
  realtime   Concurrent Socket.IO /seats room spectators (Node.js)
  all        Run stampede, journey, auth, and realtime sequentially with clean setup between runs

Configurable Environment Variables:
  VUS               Concurrent virtual users for k6 scenarios (also accepted by realtime)
  USERS             Concurrent users for realtime (and minimum attendee count to seed)
  DURATION          Test duration (e.g. 60s for k6, 30 or 30s for realtime)
  STAMPEDE_SEATS    Seat count on the stampede event (default: 50)
  JOURNEY_EVENTS    Number of 100-seat journey events (default: 6)
  THINK_TIME_SCALE  Pacing multiplier for k6 think times (default: 1; set 0 for max stress)
  KEEP_UP=1         Keep the loadtest Docker stack running after completion
  SKIP_BUILD=1      Reuse existing Docker images without rebuilding
  SKIP_SETUP=1      Skip DB reset / Redis flush (useful for running realtime alongside stampede)
  USE_LOCAL_K6=1    Force locally installed k6 binary instead of grafana/k6 Docker container

Examples:
  VUS=100 STAMPEDE_SEATS=50 ./loadtest/run.sh stampede
  VUS=150 DURATION=60s ./loadtest/run.sh journey
  VUS=15 DURATION=30s ./loadtest/run.sh auth
  USERS=100 DURATION=30 ./loadtest/run.sh realtime
  ./loadtest/run.sh all
EOF
}

if [[ $# -ne 1 ]]; then
  usage >&2
  exit 1
fi

SCENARIO="$1"
case "$SCENARIO" in
  -h|--help)
    usage
    exit 0
    ;;
  journey|stampede|auth|realtime|all)
    ;;
  *)
    echo "[run] Unknown scenario: $SCENARIO" >&2
    usage >&2
    exit 1
    ;;
esac

STACK_STARTED_BY_US=0

cleanup() {
  local exit_code=$?
  if [[ "$KEEP_UP" == "1" ]]; then
    echo "[run] KEEP_UP=1 set — leaving loadtest stack running."
    echo "[run] Tear down manually with: docker compose -f \"$COMPOSE_FILE\" down -v"
  elif [[ "$STACK_STARTED_BY_US" == "1" ]]; then
    echo "[run] Tearing down loadtest Docker stack..."
    docker compose -f "$COMPOSE_FILE" down -v --remove-orphans >/dev/null 2>&1 || true
  fi
  exit "$exit_code"
}
trap cleanup EXIT

max_int() {
  local max="$1"
  shift
  for val in "$@"; do
    if [[ -n "$val" && "$val" =~ ^[0-9]+$ && "$val" -gt "$max" ]]; then
      max="$val"
    fi
  done
  echo "$max"
}

normalize_k6_duration() {
  local raw="$1"
  local fallback="$2"
  if [[ -z "$raw" ]]; then
    echo "$fallback"
  elif [[ "$raw" =~ ^[0-9]+$ ]]; then
    echo "${raw}s"
  else
    echo "$raw"
  fi
}

normalize_seconds() {
  local raw="$1"
  local fallback="$2"
  if [[ -z "$raw" ]]; then
    echo "$fallback"
  elif [[ "$raw" =~ ^[0-9]+$ ]]; then
    echo "$raw"
  elif [[ "$raw" =~ ^([0-9]+)s$ ]]; then
    echo "${BASH_REMATCH[1]}"
  elif [[ "$raw" =~ ^([0-9]+)m$ ]]; then
    echo "$((BASH_REMATCH[1] * 60))"
  else
    echo "$fallback"
  fi
}

wait_for_api() {
  local timeout_seconds=90
  local elapsed=0
  echo "[run] Waiting for loadtest API health at ${API_HOST_URL}/health ..."
  while (( elapsed < timeout_seconds )); do
    if node -e "fetch('${API_HOST_URL}/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" 2>/dev/null; then
      echo "[run] Loadtest API is healthy (${elapsed}s)."
      return 0
    fi
    sleep 1
    elapsed=$((elapsed + 1))
  done

  echo "[run] ERROR: Loadtest API did not become healthy within ${timeout_seconds}s." >&2
  docker compose -f "$COMPOSE_FILE" logs --tail=80 api migrator postgres redis >&2 || true
  return 1
}

ensure_stack_up() {
  if [[ "$SKIP_SETUP" == "1" ]] && node -e "fetch('${API_HOST_URL}/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))" 2>/dev/null; then
    echo "[run] Reusing already-running loadtest stack (SKIP_SETUP=1)."
    return 0
  fi

  STACK_STARTED_BY_US=1
  local up_args=(-f "$COMPOSE_FILE" up -d)
  if [[ "$SKIP_BUILD" != "1" ]]; then
    up_args+=(--build)
  fi

  echo "[run] Starting isolated loadtest stack ($COMPOSE_FILE)..."
  LOADTEST_JWT_SECRET="$LOADTEST_JWT_SECRET" docker compose "${up_args[@]}"
  wait_for_api
}

run_setup() {
  local required_users="$1"
  if [[ "$SKIP_SETUP" == "1" ]]; then
    if [[ ! -f "$FIXTURES_PATH" ]]; then
      echo "[run] ERROR: SKIP_SETUP=1 was set, but $FIXTURES_PATH does not exist." >&2
      return 1
    fi
    echo "[run] Skipping DB reset & Redis flush (SKIP_SETUP=1)."
    return 0
  fi

  echo "[run] Seeding clean loadtest state (USERS=$required_users, STAMPEDE_SEATS=$STAMPEDE_SEATS, JOURNEY_EVENTS=$JOURNEY_EVENTS)..."
  DATABASE_URL="$LOADTEST_DB_URL" \
    REDIS_URL="$LOADTEST_REDIS_URL" \
    JWT_SECRET="$LOADTEST_JWT_SECRET" \
    USERS="$required_users" \
    STAMPEDE_SEATS="$STAMPEDE_SEATS" \
    JOURNEY_EVENTS="$JOURNEY_EVENTS" \
    FIXTURES_PATH="$FIXTURES_PATH" \
    node "$SCRIPT_DIR/setup.mjs"
}

run_verify_invariants() {
  DATABASE_URL="$LOADTEST_DB_URL" \
    FIXTURES_PATH="$FIXTURES_PATH" \
    LOG_SINCE="${LOG_SINCE:-}" \
    node "$SCRIPT_DIR/verify-invariants.mjs"
}

resolve_k6_runner() {
  if [[ "$USE_LOCAL_K6" == "1" ]]; then
    if command -v k6 >/dev/null 2>&1; then
      echo "local"
      return 0
    fi
    echo "[run] ERROR: USE_LOCAL_K6=1 set, but k6 binary was not found in PATH." >&2
    return 1
  fi

  if docker image inspect "$K6_IMAGE" >/dev/null 2>&1; then
    echo "docker"
    return 0
  fi

  echo "[run] Pulling k6 image ($K6_IMAGE)..." >&2
  if docker pull "$K6_IMAGE" >/dev/null 2>&1; then
    echo "docker"
    return 0
  fi

  if command -v k6 >/dev/null 2>&1; then
    echo "[run] Could not pull $K6_IMAGE — falling back to local k6 binary." >&2
    echo "local"
    return 0
  fi

  echo "[run] ERROR: Unable to pull $K6_IMAGE and no local k6 binary found." >&2
  return 1
}

run_k6_scenario() {
  local name="$1"
  local script_rel="$2"
  local scenario_vus="$3"
  local scenario_duration="$4"

  local script_abs="$SCRIPT_DIR/$script_rel"
  if [[ ! -f "$script_abs" ]]; then
    echo "[run] ERROR: Scenario script not found: $script_abs" >&2
    return 1
  fi

  mkdir -p "$RESULTS_DIR"
  local seed_users
  seed_users="$(max_int 100 "$scenario_vus" "${USER_VUS:-0}" "${USER_USERS:-0}")"
  run_setup "$seed_users"

  local runner
  runner="$(resolve_k6_runner)"

  echo ""
  echo "========================================================================"
  echo "[run] Running scenario: $name (runner=$runner, VUS=$scenario_vus, DURATION=${scenario_duration:-n/a}, THINK_TIME_SCALE=$THINK_TIME_SCALE)"
  echo "========================================================================"

  local k6_status=0
  if [[ "$runner" == "docker" ]]; then
    docker run --rm \
      --user "$(id -u):$(id -g)" \
      --network "$COMPOSE_NETWORK" \
      -v "$SCRIPT_DIR:/scripts:ro" \
      -v "$RESULTS_DIR:/results" \
      -e K6_NO_USAGE_REPORT=true \
      -e BASE_URL="$API_CONTAINER_URL" \
      -e FIXTURES_PATH="/scripts/.fixtures.json" \
      -e VUS="$scenario_vus" \
      -e USERS="$seed_users" \
      -e DURATION="$scenario_duration" \
      -e THINK_TIME_SCALE="$THINK_TIME_SCALE" \
      -e STAMPEDE_SEATS="$STAMPEDE_SEATS" \
      "$K6_IMAGE" run \
      --summary-export="/results/${name}-summary.json" \
      "/scripts/${script_rel}" || k6_status=$?
  else
    K6_NO_USAGE_REPORT=true \
      BASE_URL="$API_HOST_URL" \
      FIXTURES_PATH="$FIXTURES_PATH" \
      VUS="$scenario_vus" \
      USERS="$seed_users" \
      DURATION="$scenario_duration" \
      THINK_TIME_SCALE="$THINK_TIME_SCALE" \
      STAMPEDE_SEATS="$STAMPEDE_SEATS" \
      k6 run \
      --summary-export="$RESULTS_DIR/${name}-summary.json" \
      "$script_abs" || k6_status=$?
  fi

  local invariant_status=0
  run_verify_invariants || invariant_status=$?

  if [[ "$k6_status" -ne 0 ]]; then
    echo "[run] Scenario '$name' exited with k6 status $k6_status." >&2
    return "$k6_status"
  fi
  if [[ "$invariant_status" -ne 0 ]]; then
    return "$invariant_status"
  fi
  return 0
}

run_realtime_scenario() {
  local script_abs="$SCRIPT_DIR/scenarios/realtime-spectators.mjs"
  if [[ ! -f "$script_abs" ]]; then
    echo "[run] ERROR: Scenario script not found: $script_abs" >&2
    return 1
  fi

  local realtime_users="${USER_USERS:-${USER_VUS:-50}}"
  local realtime_duration
  realtime_duration="$(normalize_seconds "$USER_DURATION" "30")"
  local seed_users
  seed_users="$(max_int 100 "$realtime_users" "${USER_VUS:-0}" "${USER_USERS:-0}")"

  run_setup "$seed_users"

  echo ""
  echo "========================================================================"
  echo "[run] Running scenario: realtime (USERS=$realtime_users, DURATION=${realtime_duration}s, BASE_URL=$API_HOST_URL)"
  echo "========================================================================"

  BASE_URL="$API_HOST_URL" \
    FIXTURES_PATH="$FIXTURES_PATH" \
    USERS="$realtime_users" \
    VUS="$realtime_users" \
    DURATION="$realtime_duration" \
    node "$script_abs"
}

ensure_stack_up

case "$SCENARIO" in
  stampede)
    stampede_vus="${USER_VUS:-${USER_USERS:-100}}"
    run_k6_scenario "stampede" "scenarios/ticket-drop-stampede.js" "$stampede_vus" "$(normalize_k6_duration "$USER_DURATION" "30s")"
    ;;
  journey)
    journey_vus="${USER_VUS:-${USER_USERS:-50}}"
    run_k6_scenario "journey" "scenarios/realistic-journey.js" "$journey_vus" "$(normalize_k6_duration "$USER_DURATION" "60s")"
    ;;
  auth)
    auth_vus="${USER_VUS:-${USER_USERS:-10}}"
    run_k6_scenario "auth" "scenarios/auth-flow.js" "$auth_vus" "$(normalize_k6_duration "$USER_DURATION" "30s")"
    ;;
  realtime)
    run_realtime_scenario
    ;;
  all)
    overall_status=0
    run_k6_scenario "stampede" "scenarios/ticket-drop-stampede.js" "${USER_VUS:-${USER_USERS:-100}}" "$(normalize_k6_duration "$USER_DURATION" "30s")" || overall_status=$?
    run_k6_scenario "journey" "scenarios/realistic-journey.js" "${USER_VUS:-${USER_USERS:-50}}" "$(normalize_k6_duration "$USER_DURATION" "60s")" || overall_status=$?
    run_k6_scenario "auth" "scenarios/auth-flow.js" "${USER_VUS:-${USER_USERS:-10}}" "$(normalize_k6_duration "$USER_DURATION" "30s")" || overall_status=$?
    run_realtime_scenario || overall_status=$?
    exit "$overall_status"
    ;;
esac
