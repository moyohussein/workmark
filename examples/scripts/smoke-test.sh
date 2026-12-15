#!/usr/bin/env bash
# End-to-end smoke test: upload → process → download. Works for videos and photos.
#
#   WORKMARK_URL=https://workmark.you.workers.dev WORKMARK_API_KEY=... ./smoke-test.sh video.mp4
#
# Requires: curl, jq. Optional: USER_ID (default "smoke-test"), TEXT (watermark template).
set -euo pipefail

: "${WORKMARK_URL:?set WORKMARK_URL}"
: "${WORKMARK_API_KEY:?set WORKMARK_API_KEY}"
FILE="${1:?usage: smoke-test.sh <video-or-photo-file>}"
USER_ID="${USER_ID:-smoke-test}"
DEFAULT_TEXT='ID {userId} {date}'   # single-quoted: braces must reach the API untouched
TEXT="${TEXT:-$DEFAULT_TEXT}"
TIMEOUT_SEC="${TIMEOUT_SEC:-900}"

[ -f "$FILE" ] || { echo "file not found: $FILE" >&2; exit 1; }
command -v jq >/dev/null || { echo "jq is required" >&2; exit 1; }

auth=(-H "Authorization: Bearer $WORKMARK_API_KEY" -H "x-user-id: $USER_ID")
base="${WORKMARK_URL%/}"

echo "1/5 creating job…"
create=$(curl -fsS "${auth[@]}" -X POST "$base/v1/uploads" \
  -H 'content-type: application/json' \
  -d "$(jq -n --arg t "$TEXT" '{text:$t}')")
id=$(jq -r .id <<<"$create")
upload_url=$(jq -r .upload.url <<<"$create")
echo "    job id: $id"

echo "2/5 uploading $(du -h "$FILE" | cut -f1) directly to R2…"
curl -fS --progress-bar -X PUT --upload-file "$FILE" "$upload_url" -o /dev/null

echo "3/5 starting processing…"
curl -fsS "${auth[@]}" -X POST "$base/v1/jobs/$id/complete" -o /dev/null

echo "4/5 waiting for the job…"
start=$(date +%s)
while true; do
  view=$(curl -fsS "${auth[@]}" "$base/v1/jobs/$id")
  status=$(jq -r .status <<<"$view")
  printf '    %s (%ss)\n' "$status" "$(( $(date +%s) - start ))"
  case "$status" in
    done) break ;;
    failed) echo "FAILED: $(jq -c .error <<<"$view")" >&2; exit 1 ;;
  esac
  [ $(( $(date +%s) - start )) -lt "$TIMEOUT_SEC" ] || { echo "timed out after ${TIMEOUT_SEC}s" >&2; exit 1; }
  sleep 3
done
jq -c .result <<<"$view"

dlinfo=$(curl -fsS "${auth[@]}" "$base/v1/jobs/$id/download")
kind=$(jq -r .kind <<<"$dlinfo")
ext=mp4; [ "$kind" = "image" ] && ext=webp
OUT="${OUT:-watermarked.$ext}"
echo "5/5 downloading the $kind ($(jq -r .contentType <<<"$dlinfo")) to $OUT…"
curl -fS --progress-bar -o "$OUT" "$(jq -r .url <<<"$dlinfo")"
[ "$(jq -r '.publicUrl // empty' <<<"$dlinfo")" ] && echo "public URL: $(jq -r .publicUrl <<<"$dlinfo")"
echo "input $(stat -c %s "$FILE") bytes → output $(stat -c %s "$OUT") bytes"
echo "OK → $OUT"
