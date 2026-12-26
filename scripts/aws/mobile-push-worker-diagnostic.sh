#!/usr/bin/env bash
# Read-only, run on the bootstrap host through SSM by .github/workflows/aws-mobile-push-worker-diagnostic.yml.
# The GitHub deploy role may read only the web task's logs (infra/aws/bootstrap/main.tf, ReviewStagingApplicationLogs),
# so the outbox worker's push lines are read here with the host's own role, as scripts/aws/realtime-e2e-remote.sh
# already does for the same log group. Prints the counts from scripts/aws/mobile-push-worker-lines.jq and the first and
# last 20 push lines with emails and Expo push tokens redacted. Changes nothing in AWS.
set -euo pipefail

AWS_REGION="${AWS_REGION:-ap-south-1}"
LOG_GROUP="${MOBILE_PUSH_LOG_GROUP:-}"
START_MS="${MOBILE_PUSH_START_MS:-}"

[[ "$LOG_GROUP" == "/ecs/sea-n-shore-staging/outbox-worker" ]] || {
  echo "mobile-push-worker-diagnostic: unexpected log group." >&2; exit 1; }
[[ "$START_MS" =~ ^[0-9]{13}$ ]] || { echo "mobile-push-worker-diagnostic: expected a start time in ms." >&2; exit 1; }

EVENTS="$(mktemp)"
trap 'rm -f -- "$EVENTS"' EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM

aws logs filter-log-events --region "$AWS_REGION" --log-group-name "$LOG_GROUP" --start-time "$START_MS" \
  --filter-pattern '?"[mobile_push_sweep]" ?"[mobile_push_sweep_error]" ?"[mobile_push_receipts]" ?"[mobile_push_receipts_error]"' \
  --output json > "$EVENTS"

jq -r -f scripts/aws/mobile-push-worker-lines.jq "$EVENTS"
echo "=== PUSH LINES (UTC time, message), first 20 and last 20 ==="
jq -r '.events[] | [((.timestamp / 1000) | floor | todate), (.message | gsub("\\s+"; " ") | .[0:500])] | @tsv' "$EVENTS" \
  | sed -E 's/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/[redacted-email]/g; s/Expo(nent)?PushToken\[[^]]*\]/[push-token]/g' \
  | awk '{ lines[NR] = $0 } END { for (i = 1; i <= NR; i++) if (i <= 20 || i > NR - 20) print lines[i] }'
echo "MOBILE_PUSH_WORKER_DIAGNOSTIC_COMPLETE=true"
