#!/usr/bin/env sh
export PATH="/usr/local/bin:/usr/syno/bin:/usr/sbin:/sbin:/usr/bin:/bin:$PATH"
set -eu

INSTANCE=""
SRC=""
TARGET=""
CONTAINER=""
DURABLE=""
PORT=""
COMPOSE_DIR=""
WEB_SERVICE=""
STATE_DIR=""
BACKUP_DIR=""
RECREATE_WEB=0
ALLOW_SAME_VERSION=0
SKIP_WRITE_CHECK=0
FORCE_RESTART=0
EXPECTED_BUILD_ID=""
NOTICE_SECONDS=0

usage() {
  cat <<'EOF'
Usage: deploy-synology-instance.sh [options]
  --instance 30140|30141|30142  Select predefined Synology AWP instance layout
  --src <dir>                     Source repository root (default: current directory or $AWP_SRC)
  --target <dir>                  Host app mount directory mapped to /app
  --container <name>              Web container name
  --durable <name>                Durable sidecar container name
  --port <port>                   Host/container HTTP port for health probes
  --compose-dir <dir>             Directory containing docker-compose.yml (for --recreate-web)
  --web-service <svc>             Service name in docker-compose.yml (for --recreate-web)
  --state-dir <dir>               Agent state directory for 5s directory-churn verification
  --backup-dir <dir>              Optional directory for pre-deploy .tar.gz backup (verified with gzip -t)
  --recreate-web                  Recreate web container via docker compose up -d --no-deps <service>
  --allow-same-version            Allow deploying same SemVer (still blocks downgrades)
  --expected-build-id <id>        Require source .next/BUILD_ID to match this exact ID
  --notice-seconds <sec>          Write deploy-pending.json and wait <sec> before restarting
  --skip-write-check              Skip 5s live /proc/<pid>/io & state dir churn verification
  --force-restart                 Skip the active-session guard and restart immediately

Low-NVMe-write policy:
  - Build inside the existing staging container with AWP_WEBPACK_CACHE_DIR=/tmp/awp-webpack-cache
    (do NOT launch ephemeral `docker run --rm` build containers).
  - Step 3 uses incremental `rsync -a --delete --checksum --stats` by default so unchanged
    `.next` chunks, `public/pdfjs`, docs, and source files incur 0 bytes written on the target SSD.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --instance) INSTANCE="$2"; shift 2 ;;
    --src) SRC="$2"; shift 2 ;;
    --target) TARGET="$2"; shift 2 ;;
    --container) CONTAINER="$2"; shift 2 ;;
    --durable) DURABLE="$2"; shift 2 ;;
    --port) PORT="$2"; shift 2 ;;
    --compose-dir) COMPOSE_DIR="$2"; shift 2 ;;
    --web-service) WEB_SERVICE="$2"; shift 2 ;;
    --state-dir) STATE_DIR="$2"; shift 2 ;;
    --backup-dir) BACKUP_DIR="$2"; shift 2 ;;
    --recreate-web) RECREATE_WEB=1; shift ;;
    --allow-same-version) ALLOW_SAME_VERSION=1; shift ;;
    --expected-build-id) EXPECTED_BUILD_ID="$2"; shift 2 ;;
    --notice-seconds) NOTICE_SECONDS="$2"; shift 2 ;;
    --skip-write-check) SKIP_WRITE_CHECK=1; shift ;;
    --force-restart) FORCE_RESTART=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$INSTANCE" in
  "") ;;
  30140)
    TARGET="${TARGET:-/volume5/docker2/pi-agent-awp-test/agent-web-plus}"
    CONTAINER="${CONTAINER:-pi-agent-awp-test}"
    DURABLE="${DURABLE:-pi-agent-awp-test-durable}"
    PORT="${PORT:-30140}"
    COMPOSE_DIR="${COMPOSE_DIR:-/volume5/docker2/pi-agent-awp-test}"
    WEB_SERVICE="${WEB_SERVICE:-pi-agent}"
    STATE_DIR="${STATE_DIR:-/volume5/docker2/pi-agent-awp-test/data/agent/state}"
    ;;
  30141)
    TARGET="${TARGET:-/volume5/docker2/pi-agent/agent-web-plus}"
    CONTAINER="${CONTAINER:-pi-agent}"
    DURABLE="${DURABLE:-pi-agent-durable}"
    PORT="${PORT:-30141}"
    COMPOSE_DIR="${COMPOSE_DIR:-/volume5/docker2/pi-agent}"
    WEB_SERVICE="${WEB_SERVICE:-pi-agent}"
    STATE_DIR="${STATE_DIR:-/volume5/docker2/pi-agent/data/agent/state}"
    ;;
  30142)
    TARGET="${TARGET:-/volume2/docker-important/pi-agent-colleague/app}"
    CONTAINER="${CONTAINER:-pi-agent-colleague}"
    DURABLE="${DURABLE:-pi-agent-colleague-durable}"
    PORT="${PORT:-30142}"
    COMPOSE_DIR="${COMPOSE_DIR:-/volume2/docker-important/pi-agent-colleague}"
    WEB_SERVICE="${WEB_SERVICE:-pi-agent-colleague}"
    STATE_DIR="${STATE_DIR:-/volume2/docker-important/pi-agent-colleague/data/agent/state}"
    ;;
  *)
    echo "Unsupported --instance '$INSTANCE' (expected 30140, 30141, or 30142)" >&2
    exit 2
    ;;
esac

SRC="${SRC:-${AWP_SRC:-$(pwd)}}"
if [ -z "$TARGET" ] || [ -z "$CONTAINER" ] || [ -z "$PORT" ]; then
  echo "Missing required target/container/port configuration" >&2
  usage >&2
  exit 2
fi

PY_BIN="/usr/local/bin/python3"
if [ ! -x "$PY_BIN" ]; then
  PY_BIN="$(command -v python3)"
fi

# Active-session guard: never restart an instance while a session is still running.
# The durable run journal is written for every in-flight turn (standard and durable).
active_session_ids() {
  docker exec -i "$CONTAINER" python3 - <<'PY'
import json, os, sys, time
path = "/root/.pi/agent/state/durable-run-journal.json"
try:
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
except FileNotFoundError:
    print("")
    sys.exit(0)
except Exception:
    print("UNKNOWN")
    sys.exit(0)
# Runs owned by an earlier container boot stay "active" after a restart; only runs
# updated after this container's main process started belong to a live turn.
btime = next(int(line.split()[1]) for line in open("/proc/stat") if line.startswith("btime"))
stat_fields = open("/proc/1/stat").read().rsplit(") ", 1)[1].split()
hz = os.sysconf("SC_CLK_TCK")
started_ms = (btime + int(stat_fields[19]) / hz) * 1000.0
ids = []
for run in (data.get("runs") or {}).values():
    if not isinstance(run, dict) or run.get("status") != "active":
        continue
    updated = run.get("updatedAt")
    if not isinstance(updated, (int, float)):
        continue
    if updated < started_ms - 2000:
        continue
    sid = run.get("sessionId")
    if sid and str(sid) not in ids:
        ids.append(str(sid))
print(" ".join(ids))
PY
}

guard_active_sessions() {
  if [ "$FORCE_RESTART" -eq 1 ]; then
    return 0
  fi
  running="$(docker inspect -f '{{.State.Running}}' "$CONTAINER" 2>/dev/null || echo false)"
  if [ "$running" != "true" ]; then
    return 0
  fi
  ids="$(active_session_ids 2>/dev/null || echo UNKNOWN)"
  case "$ids" in
    "") return 0 ;;
    UNKNOWN)
      echo "ERROR: 无法确认 $CONTAINER 是否存在运行中的会话（durable-run-journal.json 不可读）。" >&2
      echo "       为避免中断正在执行的会话，已中止部署；确认可强制重启请加 --force-restart。" >&2
      exit 3
      ;;
    *)
      echo "ERROR: 检测到 $CONTAINER 上有运行中的会话，已中止部署以避免中断：" >&2
      for sid in $ids; do
        echo "       - ${sid}" >&2
      done
      echo "       请等待会话结束，或按接力协议由 30140/30142 执行重启；确认强制重启请加 --force-restart。" >&2
      exit 3
      ;;
  esac
}

# Acquire single-instance deploy lock per port so parallel watchers/deploys never race.
DEPLOY_LOCK="/tmp/awp-deploy-${PORT}.lock"
if command -v flock >/dev/null 2>&1; then
  exec 8>"$DEPLOY_LOCK"
  if ! flock -n 8; then
    echo "ERROR: Another deploy is already running for port ${PORT} ($DEPLOY_LOCK)" >&2
    exit 75
  fi
fi

# Never sync a half-written .next directory while a build holds $SRC/.awp-build.lock.
if [ -f "$SRC/.awp-build.lock" ] && command -v flock >/dev/null 2>&1; then
  if ! flock -s -n "$SRC/.awp-build.lock" true; then
    holder="$(cat "$SRC/.awp-build.lock" 2>/dev/null || echo 'unknown')"
    echo "ERROR: Source directory is currently building ($SRC/.awp-build.lock): $holder" >&2
    exit 75
  fi
fi

DEPLOY_PENDING_FILE=""
cleanup_deploy_pending() {
  if [ -n "$DEPLOY_PENDING_FILE" ] && [ -f "$DEPLOY_PENDING_FILE" ]; then
    rm -f "$DEPLOY_PENDING_FILE" >/dev/null 2>&1 || true
  fi
}
trap cleanup_deploy_pending EXIT INT TERM

guard_active_sessions

echo "=== 1. SEMVER ANTI-DOWNGRADE GUARD ==="
DEPLOY_META_VERS="$("$PY_BIN" - "$SRC/package.json" "$TARGET/package.json" "$ALLOW_SAME_VERSION" <<'PY'
import json, os, re, sys

src_pkg = json.load(open(sys.argv[1], encoding="utf-8"))
src_ver = src_pkg["version"]
tgt_path = sys.argv[2]
allow_same = sys.argv[3] == "1"

def parse_ver(v):
    m = re.match(r"^(\d+)\.(\d+)\.(\d+)", str(v).strip())
    if not m:
        raise ValueError(f"Non-SemVer version: {v}")
    return tuple(int(x) for x in m.groups())

tgt_ver = "0.0.0"
if os.path.isfile(tgt_path):
    tgt_ver = json.load(open(tgt_path, encoding="utf-8"))["version"]

ps = parse_ver(src_ver)
pt = parse_ver(tgt_ver)
if ps < pt:
    raise SystemExit(f"REFUSING DOWNGRADE: deployed={tgt_ver} > source={src_ver}")
print(f"{src_ver}|{tgt_ver}|{1 if ps == pt else 0}")
PY
)"
SRC_VER="$(printf '%s' "$DEPLOY_META_VERS" | cut -d'|' -f1)"
PREV_VER="$(printf '%s' "$DEPLOY_META_VERS" | cut -d'|' -f2)"
IS_SAME_VER="$(printf '%s' "$DEPLOY_META_VERS" | cut -d'|' -f3)"
echo "instance=${INSTANCE:-custom} container=$CONTAINER prev=$PREV_VER -> next=$SRC_VER"

if [ ! -f "$SRC/.next/BUILD_ID" ]; then
  echo "ERROR: Missing $SRC/.next/BUILD_ID — run scripts/awp-checked-build.sh --build first" >&2
  exit 1
fi
SRC_BUILD_ID="$(tr -d '\r\n' < "$SRC/.next/BUILD_ID")"
if [ -n "$EXPECTED_BUILD_ID" ] && [ "$SRC_BUILD_ID" != "$EXPECTED_BUILD_ID" ]; then
  echo "ERROR: Source BUILD_ID mismatch: expected=$EXPECTED_BUILD_ID actual=$SRC_BUILD_ID" >&2
  exit 1
fi
if [ "$IS_SAME_VER" = "1" ] && [ "$ALLOW_SAME_VERSION" -ne 1 ]; then
  TGT_BUILD_ID="$(tr -d '\r\n' < "$TARGET/.next/BUILD_ID" 2>/dev/null || echo '')"
  HEALTH_OK_SAME=0
  if [ -n "$TGT_BUILD_ID" ] && [ "$TGT_BUILD_ID" = "$SRC_BUILD_ID" ]; then
    hbody="$(curl -sS -m 5 "http://127.0.0.1:${PORT}/api/health" 2>/dev/null || true)"
    if printf '%s' "$hbody" | grep -q "\"version\":\"${SRC_VER}\""; then
      HEALTH_OK_SAME=1
    fi
  fi
  if [ "$HEALTH_OK_SAME" -eq 1 ]; then
    echo "DEPLOY_ALREADY_UP_TO_DATE ($CONTAINER v$SRC_VER build=$SRC_BUILD_ID)"
    exit 0
  fi
  echo "REFUSING SAME-VERSION OVERWRITE: deployed=$PREV_VER ($TGT_BUILD_ID) == source=$SRC_VER ($SRC_BUILD_ID) (pass --allow-same-version to override)" >&2
  exit 1
fi

if [ -n "$BACKUP_DIR" ] && [ -d "$TARGET" ]; then
  echo "=== 2. ARCHIVE PREVIOUS VERSION ($PREV_VER) TO $BACKUP_DIR ==="
  mkdir -p "$BACKUP_DIR"
  TS="$(date +%Y%m%d)"
  BASE_NAME="$(basename "$TARGET")"
  ARCHIVE_PATH="$BACKUP_DIR/${BASE_NAME}-${PREV_VER}-before-${SRC_VER}-${TS}.tar.gz"
  tar --exclude='node_modules' --exclude='.next/cache' -czf "$ARCHIVE_PATH" -C "$(dirname "$TARGET")" "$BASE_NAME"
  gzip -t "$ARCHIVE_PATH"
  ls -lh "$ARCHIVE_PATH"
fi

echo "=== 3. INCREMENTAL SYNC CLEAN $SRC_VER ARTIFACT TO $TARGET ==="
docker exec "$CONTAINER" rm -f /var/tmp/*.sh /var/tmp/*.mjs >/dev/null 2>&1 || true
mkdir -p "$TARGET"

SAME_DIR="$("$PY_BIN" - "$SRC" "$TARGET" <<'PY'
import os, sys
print("1" if os.path.realpath(sys.argv[1]) == os.path.realpath(sys.argv[2]) else "0")
PY
)"

if [ "$SAME_DIR" = "1" ]; then
  echo "SYNC_SKIPPED: source and target resolve to the same directory ($TARGET)"
  if [ -d "$TARGET/.next/cache" ]; then
    rm -rf "$TARGET/.next/cache"
  fi
elif command -v rsync >/dev/null 2>&1; then
  # Remove any historical .next/cache on target without touching unchanged runtime artifacts.
  if [ -d "$TARGET/.next/cache" ]; then
    rm -rf "$TARGET/.next/cache"
  fi
  # Keep rsync --delete clean on disk; previous static chunk generations are retained
  # client-side by public/sw.js (RETAINED_PREVIOUS_STATIC_CACHES=2) to avoid unbounded chunk buildup.
  echo "SYNC_MODE: rsync -a --delete --checksum --human-readable --stats"
  RSYNC_OUT="$(rsync -a --delete --checksum --human-readable --stats \
    --exclude='/.git' \
    --exclude='/node_modules' \
    --exclude='/.next/cache' \
    --exclude='.env' \
    --exclude='.env.*' \
    --exclude='/test-results' \
    --exclude='/scripts/qa/.quality-runs' \
    --exclude='/tsconfig.tsbuildinfo' \
    --exclude='/output' \
    --exclude='/.awp-deploy-meta.json' \
    --exclude='/.awp-build.lock' \
    --exclude='/.awp-locks' \
    "$SRC/" "$TARGET/")"
  printf '%s\n' "$RSYNC_OUT" | grep -E '^(Number of files|Number of created files|Number of deleted files|Number of regular files transferred|Total file size|Total transferred file size|Literal data|Matched data):' || printf '%s\n' "$RSYNC_OUT"
else
  echo "SYNC_MODE: tar fallback (rsync not found)"
  TAR_PATH="/tmp/awp-deploy-${PORT}-$$.tar"
  tar -cf "$TAR_PATH" -C "$SRC" \
    --exclude='.git' \
    --exclude='node_modules' \
    --exclude='.next/cache' \
    --exclude='.env' \
    --exclude='.env.*' \
    --exclude='test-results' \
    --exclude='scripts/qa/.quality-runs' \
    --exclude='tsconfig.tsbuildinfo' \
    --exclude='output' \
    --exclude='.awp-deploy-meta.json' \
    --exclude='.awp-build.lock' \
    --exclude='.awp-locks' \
    .
  rm -rf "$TARGET/.next" "$TARGET/public/agent-web-assets"
  tar -xf "$TAR_PATH" -C "$TARGET"
  rm -f "$TAR_PATH"
fi

GIT_COMMIT="$(git -c safe.directory="$SRC" -C "$SRC" rev-parse --short HEAD 2>/dev/null || true)"
GIT_BRANCH="$(git -c safe.directory="$SRC" -C "$SRC" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
if [ -z "$GIT_COMMIT" ] || [ -z "$GIT_BRANCH" ]; then
  eval "$("$PY_BIN" - "$SRC" <<'PY'
import os, shlex, sys
src = sys.argv[1]
git_entry = os.path.join(src, ".git")
git_dir = git_entry
if os.path.isfile(git_entry):
    first = open(git_entry, "r", encoding="utf-8").read().splitlines()[0].strip()
    if first.startswith("gitdir:"):
        raw = first.split(":", 1)[1].strip()
        git_dir = raw if os.path.isabs(raw) else os.path.normpath(os.path.join(src, raw))
head_file = os.path.join(git_dir, "HEAD")
commit, branch = "unknown", "unknown"
try:
    head = open(head_file, "r", encoding="utf-8").read().strip()
    if head.startswith("ref: "):
        ref = head[5:].strip()
        branch = ref[11:] if ref.startswith("refs/heads/") else ref
        ref_path = os.path.join(git_dir, ref)
        if os.path.isfile(ref_path):
            commit = open(ref_path, "r", encoding="utf-8").read().strip()[:7]
        else:
            packed = os.path.join(git_dir, "packed-refs")
            if os.path.isfile(packed):
                for line in open(packed, "r", encoding="utf-8"):
                    line = line.strip()
                    if line and not line.startswith("#") and not line.startswith("^"):
                        parts = line.split(" ", 1)
                        if len(parts) == 2 and parts[1] == ref:
                            commit = parts[0][:7]
                            break
    elif len(head) >= 7:
        commit = head[:7]
        branch = "HEAD"
except OSError:
    pass
print(f"GIT_COMMIT={shlex.quote(commit or 'unknown')}")
print(f"GIT_BRANCH={shlex.quote(branch or 'unknown')}")
PY
)"
fi
# Exported source trees carry no .git, so gitCommit/gitBranch stay "unknown".
# Record where the build came from and which build it was, so a deployed
# instance stays traceable even without git metadata.
DEPLOY_BUILD_ID=""
if [ -f "$SRC/.next/BUILD_ID" ]; then
  DEPLOY_BUILD_ID="$(head -c 200 "$SRC/.next/BUILD_ID" 2>/dev/null | tr -d '\n\r' || true)"
fi
"$PY_BIN" - "$TARGET/.awp-deploy-meta.json" "$SRC_VER" "$PREV_VER" "$GIT_COMMIT" "$GIT_BRANCH" "$CONTAINER" "$PORT" "$SRC" "$DEPLOY_BUILD_ID" <<'PY'
import datetime, json, sys
out_path, ver, prev, commit, branch, container, port, src_dir, build_id = sys.argv[1:10]
meta = {
    "version": ver,
    "previousVersion": prev,
    "gitCommit": commit,
    "gitBranch": branch,
    "sourceDir": src_dir,
    "buildId": build_id or None,
    "container": container,
    "port": int(port),
    "deployedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
}
with open(out_path, "w", encoding="utf-8") as f:
    json.dump(meta, f, ensure_ascii=False, indent=2)
    f.write("\n")
PY

echo "=== 4. VERIFY CONTAINER FILES ==="
docker exec "$CONTAINER" sh -c "
  set -e
  test -e /app/node_modules/next/package.json
  grep -q '\"version\": \"${SRC_VER}\"' /app/package.json
  test -e /app/.awp-deploy-meta.json
  test ! -d /app/.next/cache
"

echo "=== 5. RESTART / RECREATE TARGET SERVICES ==="
guard_active_sessions
if [ -n "$STATE_DIR" ] && [ -d "$STATE_DIR" ]; then
  DEPLOY_PENDING_FILE="$STATE_DIR/deploy-pending.json"
  "$PY_BIN" - "$DEPLOY_PENDING_FILE" "$SRC_VER" "$SRC_BUILD_ID" "$NOTICE_SECONDS" <<'PY'
import datetime, json, sys
out, ver, bid, nsec = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4] or "0")
now = datetime.datetime.now(datetime.timezone.utc)
payload = {
    "targetVersion": ver,
    "sourceBuildId": bid,
    "noticeAt": now.isoformat(),
    "restartAt": (now + datetime.timedelta(seconds=max(0, nsec))).isoformat(),
}
with open(out, "w", encoding="utf-8") as f:
    json.dump(payload, f, ensure_ascii=False)
PY
  chmod 0644 "$DEPLOY_PENDING_FILE" >/dev/null 2>&1 || true
  if [ "$NOTICE_SECONDS" -gt 0 ]; then
    echo "NOTICE_WAIT: broadcasting deploy-pending.json for ${NOTICE_SECONDS}s before restart"
    sleep "$NOTICE_SECONDS"
  fi
fi
if [ "$RECREATE_WEB" -eq 1 ]; then
  if [ -z "$COMPOSE_DIR" ] || [ -z "$WEB_SERVICE" ]; then
    echo "ERROR: --recreate-web requires --compose-dir and --web-service" >&2
    exit 2
  fi
  (cd "$COMPOSE_DIR" && docker compose up -d --no-deps "$WEB_SERVICE")
  if [ -n "$DURABLE" ]; then
    docker restart "$DURABLE"
  fi
else
  if [ -n "$DURABLE" ]; then
    docker restart "$CONTAINER" "$DURABLE"
  else
    docker restart "$CONTAINER"
  fi
fi

echo "=== 6. POLL http://127.0.0.1:${PORT}/api/health ==="
i=0
ok=0
while [ "$i" -lt 30 ]; do
  i=$((i + 1))
  body="$(curl -sS -w '\nHTTP %{http_code}' "http://127.0.0.1:${PORT}/api/health" 2>/dev/null || true)"
  code="$(printf '%s\n' "$body" | tail -n 1)"
  json_body="$(printf '%s\n' "$body" | sed '$d')"
  if [ "$code" = "HTTP 200" ] && printf '%s' "$json_body" | grep -q "\"version\":\"${SRC_VER}\""; then
    echo "HEALTH_OK (attempt $i): $json_body"
    ok=1
    break
  fi
  sleep 2
done
if [ "$ok" -ne 1 ]; then
  echo "HEALTH_POLL_FAILED on port $PORT" >&2
  curl -i -sS "http://127.0.0.1:${PORT}/api/health" || true
  exit 1
fi

root_code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT}/")"
login_code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT}/login")"
echo "GET / -> HTTP $root_code; GET /login -> HTTP $login_code"
test "$root_code" = "200" -o "$root_code" = "307"
test "$login_code" = "200"

echo "=== 7. WAIT FOR DOCKER HEALTHY STATUS ==="
j=0
while [ "$j" -lt 25 ]; do
  j=$((j + 1))
  st_web="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$CONTAINER" 2>/dev/null || echo none)"
  st_dur="none"
  if [ -n "$DURABLE" ]; then
    st_dur="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$DURABLE" 2>/dev/null || echo none)"
  fi
  web_ready=0
  dur_ready=0
  if [ "$st_web" = "healthy" ] || [ "$st_web" = "none" ]; then web_ready=1; fi
  if [ -z "$DURABLE" ] || [ "$st_dur" = "healthy" ] || [ "$st_dur" = "none" ]; then dur_ready=1; fi
  if [ "$web_ready" -eq 1 ] && [ "$dur_ready" -eq 1 ]; then
    echo "DOCKER_HEALTH: web=$st_web durable=$st_dur (attempt $j)"
    break
  fi
  sleep 2
done

if [ "$SKIP_WRITE_CHECK" -eq 0 ] && [ -n "$STATE_DIR" ]; then
  echo "=== 8. LIVE 5s DISK WRITE & STATE DIR CHURN CHECK ==="
  "$PY_BIN" - "$CONTAINER" "$PORT" "$STATE_DIR" <<'PY'
import os, subprocess, sys, time, urllib.request

container, port, state_dir = sys.argv[1:4]
pid = subprocess.check_output(["docker", "inspect", "--format", "{{.State.Pid}}", container], text=True).strip()

def read_io(p):
    d = {}
    with open(f"/proc/{p}/io", encoding="utf-8") as f:
        for ln in f:
            k, v = ln.split(":", 1)
            d[k.strip()] = int(v.strip())
    return d

def scan_dirs():
    out = {}
    for sub in ("pi-completion-review-v1", "enhancement-state"):
        base = os.path.join(state_dir, sub)
        if os.path.isdir(base):
            out[base] = os.stat(base).st_mtime_ns
            for dp, _, _ in os.walk(base):
                out[dp] = os.stat(dp).st_mtime_ns
    return out

m1 = scan_dirs()
io1 = read_io(pid)
for _ in range(5):
    for pth in ("/api/health", "/"):
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}{pth}", timeout=2).read()
        except Exception:
            pass
    time.sleep(1)
m2 = scan_dirs()
io2 = read_io(pid)
changed = [k for k in sorted(set(m1) | set(m2)) if m1.get(k) != m2.get(k)]
write_mib = (io2["write_bytes"] - io1["write_bytes"]) / 1048576.0
wchar_mib = (io2["wchar"] - io1["wchar"]) / 1048576.0
syscw = io2["syscw"] - io1["syscw"]
print(f"{container} PID={pid}: 5s write_bytes={write_mib:.2f} MiB, wchar={wchar_mib:.2f} MiB, syscw={syscw}")
print(f"state changed dirs in 5s: {len(changed)} {changed[:10]}")
assert len(changed) == 0, f"Unexpected state dir churn during idle read polling: {changed}"
PY
fi

cleanup_deploy_pending
echo "DEPLOY_SYNOLOGY_INSTANCE_OK ($CONTAINER v$SRC_VER build=$SRC_BUILD_ID)"
