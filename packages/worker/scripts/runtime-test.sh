#!/usr/bin/env bash
# Runs the REAL Worker in workerd (via `wrangler dev`) with local KV, R2 and Workflows, and checks the
# API and Workflow wiring. Containers are disabled, so the encode step cannot succeed here; everything up
# to that boundary is exercised. No Cloudflare account, network or Docker needed.
#
#   npm run test:runtime -w packages/worker                 # fast checks (~30s)
#   WAIT_FOR_FAILURE=1 npm run test:runtime -w packages/worker   # also waits ~4 min for retries to exhaust
set -uo pipefail
cd "$(dirname "$0")/.."

PORT="${PORT:-8797}"
U="http://127.0.0.1:$PORT"
KEY="runtime-test-key-0123456789abcdef"
command -v jq >/dev/null || { echo "jq is required" >&2; exit 2; }
command -v ffmpeg >/dev/null || { echo "ffmpeg is required (to make a tiny test video)" >&2; exit 2; }

TMP="$(mktemp -d)"
LOG="$TMP/dev.log"
export WRANGLER_SEND_METRICS=false CI=1 NO_COLOR=1

setsid npx wrangler dev --port "$PORT" --persist-to "$TMP/state" --enable-containers=false \
  --var "API_KEY:$KEY" --var "R2_ACCESS_KEY_ID:AKIDLOCAL" --var "R2_SECRET_ACCESS_KEY:secretsecretsecretsecretsecret1234" \
  >"$LOG" 2>&1 &
DEV_PID=$!
cleanup() { kill -- "-$DEV_PID" 2>/dev/null || kill "$DEV_PID" 2>/dev/null; rm -rf "$TMP"; }
trap cleanup EXIT

for _ in $(seq 1 60); do grep -q "Ready on" "$LOG" 2>/dev/null && break; sleep 1; done
grep -q "Ready on" "$LOG" || { echo "wrangler dev did not start:"; tail -20 "$LOG"; exit 1; }

FAIL=0
check() { # description actual expected
  if [ "$2" = "$3" ]; then printf '  ok   %s\n' "$1"; else printf '  FAIL %s\n       expected: %s\n       actual:   %s\n' "$1" "$3" "$2"; FAIL=1; fi
}
api() { curl -s -m 20 -H "Authorization: Bearer $KEY" -H "x-user-id: ${USER_ID:-alice}" "$@"; }
code() { curl -s -m 20 -o /dev/null -w '%{http_code}' "$@"; }

echo "Worker running in workerd on :$PORT"
check "GET /healthz" "$(curl -s -m 10 "$U/healthz")" '{"ok":true}'
check "401 without credentials" "$(code -X POST "$U/v1/uploads")" "401"
check "401 with a wrong key" "$(code -X POST "$U/v1/uploads" -H 'Authorization: Bearer wrong-wrong-wrong-wrong' -H 'x-user-id: a')" "401"

CREATE="$(api -X POST "$U/v1/uploads" -H 'content-type: application/json' -d '{"text":"ID {userId}"}')"
ID="$(jq -r .id <<<"$CREATE")"
check "create job returns a uuid" "$(grep -cE '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' <<<"$ID")" "1"
check "upload URL is a signed R2 PUT for raw/<id>" \
  "$(jq -r '[.upload.method, (.upload.url|contains("/raw/'"$ID"'")), (.upload.url|contains("X-Amz-Signature="))] | join(",")' <<<"$CREATE")" "PUT,true,true"
check "status before complete is awaiting_upload (Workflow 'not found' is recognised)" "$(api "$U/v1/jobs/$ID" | jq -r .status)" "awaiting_upload"
check "complete with nothing uploaded -> 409 upload_missing" "$(api -X POST "$U/v1/jobs/$ID/complete" | jq -r .error.code)" "upload_missing"
check "another user cannot see the job (404)" "$(USER_ID=mallory code -H "Authorization: Bearer $KEY" -H 'x-user-id: mallory' "$U/v1/jobs/$ID")" "404"
check "malformed job id -> 404" "$(code -H "Authorization: Bearer $KEY" -H 'x-user-id: alice' "$U/v1/jobs/not-a-uuid")" "404"

ffmpeg -v error -y -f lavfi -i testsrc=size=320x180:rate=10:duration=1 -c:v libx264 -pix_fmt yuv420p "$TMP/tiny.mp4"
npx wrangler r2 object put "workmark-videos/raw/$ID" --local --persist-to "$TMP/state" --file "$TMP/tiny.mp4" >/dev/null 2>&1
check "complete after upload -> 202" "$(code -X POST -H "Authorization: Bearer $KEY" -H 'x-user-id: alice' "$U/v1/jobs/$ID/complete")" "202"
check "complete again is idempotent -> 202" "$(code -X POST -H "Authorization: Bearer $KEY" -H 'x-user-id: alice' "$U/v1/jobs/$ID/complete")" "202"
sleep 2
check "job is now in flight" "$(api "$U/v1/jobs/$ID" | jq -r '.status | IN("queued","processing")')" "true"
check "download before done -> 409 not_ready" "$(api "$U/v1/jobs/$ID/download" | jq -r .error.code)" "not_ready"

if [ "${WAIT_FOR_FAILURE:-0}" = "1" ]; then
  echo "  ... waiting for step retries to exhaust (about 3.5 minutes with containers disabled)"
  for _ in $(seq 1 40); do S="$(api "$U/v1/jobs/$ID" | jq -r .status)"; [ "$S" = "failed" ] && break; sleep 10; done
  check "retries exhausted -> failed with sanitized encode_failed" "$(api "$U/v1/jobs/$ID" | jq -c '[.status, .error.code]')" '["failed","encode_failed"]'
  check "internal error text is not leaked" "$(api "$U/v1/jobs/$ID" | grep -c 'Containers have not been enabled')" "0"
fi

echo
if [ "$FAIL" = "0" ]; then echo "ALL RUNTIME CHECKS PASSED"; else echo "SOME RUNTIME CHECKS FAILED (log: $LOG kept until exit)"; tail -15 "$LOG"; fi
exit "$FAIL"
