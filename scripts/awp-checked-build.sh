#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
mode="${1:---build}"
if [[ "$mode" != "--verify" && "$mode" != "--build" ]] || [[ $# -gt 1 ]]; then
  printf 'Usage: %s [--verify|--build]\n' "$0" >&2
  exit 2
fi

if [[ "$mode" == "--build" ]]; then
  lock_file="$root/.awp-build.lock"
  if command -v flock >/dev/null 2>&1; then
    exec 9>"$lock_file"
    if ! flock -n 9; then
      holder="$(cat "$lock_file" 2>/dev/null || echo 'unknown')"
      printf 'ERROR: Another AWP build is already running (%s); holder=%s\n' "$lock_file" "$holder" >&2
      exit 75
    fi
    printf '{"pid":%s,"mode":"%s","host":"%s","startedAt":"%s"}\n' "$$" "$mode" "$(hostname 2>/dev/null || echo unknown)" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >&9
    trap 'truncate -s 0 "$lock_file" >/dev/null 2>&1 || true' EXIT
  fi
  # Default webpack cache to tmpfs inside container to minimize SSD writes.
  export AWP_WEBPACK_CACHE_DIR="${AWP_WEBPACK_CACHE_DIR:-/tmp/awp-webpack-cache}"
fi

# Direct Next.js builds bypass npm's prebuild hook. Never embed an older
# static asset manifest with newer source files.
node "$root/scripts/build-static-assets.cjs" --verify
if [[ "$mode" == "--build" ]]; then
  node "$root/node_modules/next/dist/bin/next" build "$root" --webpack
  node "$root/scripts/check-client-budget.cjs"
fi
