#!/usr/bin/env bash
set -euo pipefail
export PATH="/usr/local/bin:/usr/syno/bin:/usr/sbin:/sbin:/usr/bin:/bin:$PATH"

INSTANCE=""
SRC=""
EXPECTED_BUILD_ID=""
RESULT_FILE=""
IDLE_SECONDS=90
POLL_SECONDS=5
MAX_WAIT_SECONDS=1800
NOTICE_SECONDS=5

usage() {
  cat <<'EOF'
Usage: awp-idle-deploy.sh --instance 30140|30141 --src <dir> [options]
  --instance 30140|30141       Target instance (30142 requires explicit manual deploy)
  --src <dir>                  Built source directory (e.g. 30140 agent-web-plus)
  --expected-build-id <id>     Pin expected .next/BUILD_ID (default: read from --src)
  --result-file <path>         Optional JSON result output path
  --idle-seconds <sec>         Required idle window without active runs/session writes (default: 90)
  --notice-seconds <sec>       Broadcast deploy-pending.json before restarting (default: 5)
  --max-wait-seconds <sec>     Max wait budget before exiting timeout (default: 1800)

Guarantees:
  - Single global watcher per target port via flock (/tmp/awp-idle-deploy-<port>.lock).
  - Idempotent: if target already serves expected version + BUILD_ID, exits 0 with status=success.
  - Never restarts while durable-run-journal reports active runs or session jsonl files were recently written.
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --instance) INSTANCE="$2"; shift 2 ;;
    --src) SRC="$2"; shift 2 ;;
    --expected-build-id) EXPECTED_BUILD_ID="$2"; shift 2 ;;
    --result-file) RESULT_FILE="$2"; shift 2 ;;
    --idle-seconds) IDLE_SECONDS="$2"; shift 2 ;;
    --notice-seconds) NOTICE_SECONDS="$2"; shift 2 ;;
    --max-wait-seconds) MAX_WAIT_SECONDS="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$INSTANCE" in
  30140)
    PORT=30140; CONTAINER="pi-agent-awp-test"
    TARGET="/volume5/docker2/pi-agent-awp-test/agent-web-plus"
    SESSIONS_DIR="/volume5/docker2/pi-agent-awp-test/sessions-ssd-20260930"
    ;;
  30141)
    PORT=30141; CONTAINER="pi-agent"
    TARGET="/volume5/docker2/pi-agent/agent-web-plus"
    SESSIONS_DIR="/volume5/docker2/pi-agent/sessions-ssd-20260930"
    ;;
  *)
    echo "ERROR: --instance must be 30140 or 30141" >&2
    exit 2
    ;;
esac

if [[ -z "$SRC" || ! -f "$SRC/package.json" || ! -f "$SRC/.next/BUILD_ID" ]]; then
  echo "ERROR: --src must be a built AWP directory with package.json and .next/BUILD_ID" >&2
  exit 2
fi

PY_BIN="/usr/local/bin/python3"
[[ -x "$PY_BIN" ]] || PY_BIN="$(command -v python3)"

EXPECTED_VER="$("$PY_BIN" -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$SRC/package.json")"
SRC_BUILD_ID="$(tr -d '\r\n' < "$SRC/.next/BUILD_ID")"
EXPECTED_BUILD_ID="${EXPECTED_BUILD_ID:-$SRC_BUILD_ID}"
if [[ "$SRC_BUILD_ID" != "$EXPECTED_BUILD_ID" ]]; then
  echo "ERROR: source BUILD_ID ($SRC_BUILD_ID) != expected ($EXPECTED_BUILD_ID)" >&2
  exit 1
fi

write_result() {
  local status="$1" detail="$2" already="${3:-false}"
  if [[ -n "$RESULT_FILE" ]]; then
    mkdir -p "$(dirname "$RESULT_FILE")"
    "$PY_BIN" - "$RESULT_FILE" "$status" "$detail" "$already" "$INSTANCE" "$EXPECTED_VER" "$EXPECTED_BUILD_ID" <<'PY'
import datetime, json, sys
out, status, detail, already, inst, ver, bid = sys.argv[1:8]
with open(out, "w", encoding="utf-8") as f:
    json.dump({
        "status": status,
        "detail": detail,
        "alreadyDeployed": already == "true",
        "instance": inst,
        "expectedVersion": ver,
        "expectedBuildId": bid,
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }, f, ensure_ascii=False, indent=2)
    f.write("\n")
PY
  fi
}

is_already_deployed() {
  local tgt_bid hbody
  tgt_bid="$(tr -d '\r\n' < "$TARGET/.next/BUILD_ID" 2>/dev/null || echo '')"
  [[ -n "$tgt_bid" && "$tgt_bid" == "$EXPECTED_BUILD_ID" ]] || return 1
  hbody="$(curl -sS -m 5 "http://127.0.0.1:${PORT}/api/health" 2>/dev/null || true)"
  printf '%s' "$hbody" | grep -q "\"version\":\"${EXPECTED_VER}\""
}

LOCK_FILE="/tmp/awp-idle-deploy-${PORT}.lock"
exec 7>"$LOCK_FILE"
if ! flock -n 7; then
  holder="$(cat "$LOCK_FILE" 2>/dev/null || echo 'unknown')"
  echo "INFO: Another idle-deploy watcher is already active for port ${PORT}: $holder"
  exit 0
fi
printf '{"pid":%s,"version":"%s","buildId":"%s","startedAt":"%s"}\n' "$$" "$EXPECTED_VER" "$EXPECTED_BUILD_ID" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >&7
trap 'truncate -s 0 "$LOCK_FILE" >/dev/null 2>&1 || true' EXIT

if is_already_deployed; then
  echo "[idle-deploy:${PORT}] already deployed v${EXPECTED_VER} build=${EXPECTED_BUILD_ID}; exiting success"
  write_result "success" "already deployed" "true"
  exit 0
fi

is_idle() {
  "$PY_BIN" - "$CONTAINER" "$SESSIONS_DIR" "$IDLE_SECONDS" <<'PY'
import os, subprocess, sys, time

container, sdir, idle_s = sys.argv[1], sys.argv[2], int(sys.argv[3])
check = (
    "import json,os,sys\n"
    "p='/root/.pi/agent/state/durable-run-journal.json'\n"
    "if not os.path.exists(p): sys.exit(0)\n"
    "d=json.load(open(p))\n"
    "b=next(int(l.split()[1]) for l in open('/proc/stat') if l.startswith('btime'))\n"
    "sf=open('/proc/1/stat').read().rsplit(') ',1)[1].split()\n"
    "st=(b+int(sf[19])/os.sysconf('SC_CLK_TCK'))*1000.0\n"
    "act=[r.get('sessionId') for r in (d.get('runs') or {}).values() if isinstance(r,dict) and r.get('status')=='active' and isinstance(r.get('updatedAt'),(int,float)) and r['updatedAt']>=st-2000]\n"
    "print(' '.join(str(x) for x in act if x))"
)
try:
    out = subprocess.check_output(["docker", "exec", "-i", container, "python3", "-c", check], text=True, timeout=10).strip()
    if out:
        sys.exit(1)
except Exception:
    sys.exit(1)

cutoff = time.time() - idle_s
if os.path.isdir(sdir):
    for dp, _, fns in os.walk(sdir):
        for fn in fns:
            if not fn.endswith(".jsonl"):
                continue
            try:
                if os.stat(os.path.join(dp, fn)).st_mtime >= cutoff:
                    sys.exit(1)
            except OSError:
                continue
sys.exit(0)
PY
}

start_ts="$(date +%s)"
confirmations=0
echo "[idle-deploy:${PORT}] waiting for idle (${IDLE_SECONDS}s) to deploy v${EXPECTED_VER} build=${EXPECTED_BUILD_ID}"
while true; do
  if is_already_deployed; then
    echo "[idle-deploy:${PORT}] already deployed by another run; exiting success"
    write_result "success" "already deployed" "true"
    exit 0
  fi
  if is_idle; then
    confirmations=$((confirmations + 1))
    if [[ "$confirmations" -ge 2 ]]; then
      break
    fi
  else
    confirmations=0
  fi
  now_ts="$(date +%s)"
  if (( now_ts - start_ts >= MAX_WAIT_SECONDS )); then
    echo "[idle-deploy:${PORT}] timeout after ${MAX_WAIT_SECONDS}s" >&2
    write_result "timeout" "waited ${MAX_WAIT_SECONDS}s without idle window" "false"
    exit 1
  fi
  sleep "$POLL_SECONDS"
done

if is_already_deployed; then
  echo "[idle-deploy:${PORT}] already deployed right before sync; exiting success"
  write_result "success" "already deployed" "true"
  exit 0
fi

echo "[idle-deploy:${PORT}] deploying v${EXPECTED_VER} build=${EXPECTED_BUILD_ID}"
if bash "$SRC/scripts/deploy-synology-instance.sh" \
  --instance "$INSTANCE" \
  --src "$SRC" \
  --expected-build-id "$EXPECTED_BUILD_ID" \
  --notice-seconds "$NOTICE_SECONDS"; then
  write_result "success" "deployed v${EXPECTED_VER} build=${EXPECTED_BUILD_ID}" "false"
  exit 0
fi

if is_already_deployed; then
  write_result "success" "already deployed after concurrent run" "true"
  exit 0
fi

write_result "failed" "deploy-synology-instance.sh exited non-zero" "false"
exit 1
