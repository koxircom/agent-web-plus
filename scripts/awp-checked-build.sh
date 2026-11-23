#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
mode="${1:---build}"
if [[ "$mode" != "--verify" && "$mode" != "--build" ]] || [[ $# -gt 1 ]]; then
  printf 'Usage: %s [--verify|--build]\n' "$0" >&2
  exit 2
fi

# Direct Next.js builds bypass npm's prebuild hook. Never embed an older
# enhancement manifest or deploy its public bundle with newer source modules.
node "$root/enhancements/build-pi-web-enhancements.cjs" --verify
if [[ "$mode" == "--build" ]]; then
  node "$root/node_modules/next/dist/bin/next" build "$root" --webpack
  node "$root/scripts/check-client-budget.cjs"
fi
