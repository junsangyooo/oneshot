#!/usr/bin/env bash
# Run every check (lint, typecheck, unit, build, all e2e specs) against a throwaway
# server inside the Playwright container. Results go to $RESULTS (default /results).
#   docker run --rm -v <repo>:/work -v <out>:/results -w /work/apps/oneshot \
#     mcr.microsoft.com/playwright:v1.61.1-noble bash ops/test-all.sh
set -uo pipefail
cd "$(dirname "$0")/.."
RESULTS="${RESULTS:-/results}"; mkdir -p "$RESULTS/e2e"
SUMMARY="$RESULTS/summary.md"
echo "# OneShot test run $(date -u +%FT%TZ) @ $(git rev-parse --short HEAD 2>/dev/null)" > "$SUMMARY"
step() { # name, command...
  local name="$1"; shift
  if "$@" > "$RESULTS/$name.log" 2>&1; then echo "- $name: PASS" >> "$SUMMARY"; else echo "- $name: FAIL (see $name.log)" >> "$SUMMARY"; fi
}
corepack enable >/dev/null 2>&1 || true
step install corepack pnpm install --frozen-lockfile
step lint corepack pnpm -r lint
step typecheck corepack pnpm -r typecheck
step unit corepack pnpm -r test
export VITE_PUBLIC_ORIGIN=http://127.0.0.1:2567 VITE_WS_URL=ws://127.0.0.1:2567 VITE_API_URL=http://127.0.0.1:2567 VITE_ROOM_CODE_LENGTH=4
step build corepack pnpm -r build
set -a; . server/.env.example; set +a
export NODE_ENV=production PUBLIC_ORIGIN=http://127.0.0.1:2567 SERVER_PORT=2567 SESSION_SECRET=test-only-secret-0123456789 ROOM_CODE_LENGTH=4 CREATE_ROOM_LIMIT_PER_MIN=100000
node server/dist/index.js > "$RESULTS/server.log" 2>&1 &
SERVER_PID=$!
for i in $(seq 1 30); do curl -sf http://127.0.0.1:2567/healthz >/dev/null && break; sleep 1; done
echo "" >> "$SUMMARY"; echo "## e2e (per spec file)" >> "$SUMMARY"
cd e2e
for spec in tests/*.spec.ts; do
  name="$(basename "$spec" .spec.ts)"
  E2E_BASE_URL=http://127.0.0.1:2567 PLAYWRIGHT_JSON_OUTPUT_NAME="$RESULTS/e2e/$name.json" \
    npx playwright test "$spec" --workers=2 --retries=1 --reporter=list,json --output="$RESULTS/e2e/artifacts-$name" > "$RESULTS/e2e/$name.log" 2>&1
  code=$?
  line="$(grep -E '^\s+[0-9]+ (passed|failed|flaky|skipped)' "$RESULTS/e2e/$name.log" | tr '\n' ' ')"
  echo "- $name: $([ $code -eq 0 ] && echo PASS || echo FAIL) — $line" >> "$SUMMARY"
done
kill "$SERVER_PID" 2>/dev/null
echo "" >> "$SUMMARY"; echo "finished $(date -u +%FT%TZ)" >> "$SUMMARY"
touch "$RESULTS/DONE"
