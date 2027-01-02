#!/usr/bin/env bash
# Owner (2 Jan 2027): watch the web logs for Founding Member checkout errors on the day the plan is switched on.
# Read-only: it calls only ecs describe-services, ecs describe-task-definition and logs filter-log-events. It prints
# error labels, error class names, counts and UTC times. It never prints message text, IDs, names or emails (the
# repository is public).
#
# Guard (scripts/aws/founding-member-log-watch-action.txt):
#   plan                 checks this script and reads nothing.
#   watch-once <sha>     from an owner-merged arm: one check every WATCH_INTERVAL_SECONDS until WATCH_END_UTC
#                        (default 16:30 UTC, 10 PM IST), at most WATCH_MAX_SECONDS.
set -euo pipefail

GUARD_FILE="scripts/aws/founding-member-log-watch-action.txt"
ACTION="$(cut -d' ' -f1 < "$GUARD_FILE" | tr -d '[:space:]')"
case "$ACTION" in
  plan) echo "FM_LOG_WATCH_PLAN_ONLY_NO_READ"; exit 0 ;;
  watch-once) ;;
  *) echo "Unexpected guard action: $ACTION" >&2; exit 1 ;;
esac

: "${AWS_REGION:?}" "${ECS_CLUSTER:?}" "${ECS_SERVICE:?}" "${ECS_TASK_DEFINITION:?}" "${ECS_CONTAINER_NAME:?}"
: "${AWS_ROLE_TO_ASSUME:?}" "${ACTIONS_ID_TOKEN_REQUEST_URL:?}" "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:?}"

# Sign in for one hour with the job's GitHub OIDC token. Nothing here is printed.
sign_in() {
  local token creds
  token=$(curl -fsS --retry 3 -H "Authorization: Bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
    "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=sts.amazonaws.com" | jq -r '.value // empty')
  [[ -n "$token" ]] || { echo "No OIDC token." >&2; return 1; }
  unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
  creds=$(aws sts assume-role-with-web-identity --region "$AWS_REGION" --role-arn "$AWS_ROLE_TO_ASSUME" \
    --role-session-name "fm-log-watch-${GITHUB_RUN_ID:-local}" --web-identity-token "$token" --duration-seconds 3600 \
    --query Credentials --output json)
  export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
  AWS_ACCESS_KEY_ID=$(jq -r .AccessKeyId <<<"$creds")
  AWS_SECRET_ACCESS_KEY=$(jq -r .SecretAccessKey <<<"$creds")
  AWS_SESSION_TOKEN=$(jq -r .SessionToken <<<"$creds")
  [[ -n "$AWS_ACCESS_KEY_ID" && -n "$AWS_SESSION_TOKEN" ]]
}
sign_in
INTERVAL="${WATCH_INTERVAL_SECONDS:-900}"
MAX_SECONDS="${WATCH_MAX_SECONDS:-20400}"
END_UTC="${WATCH_END_UTC:-$(date -u +%Y-%m-%d)T16:30:00Z}"
[[ "$INTERVAL" =~ ^[0-9]+$ ]] && (( INTERVAL >= 60 && INTERVAL <= 3600 )) || { echo "Bad interval." >&2; exit 1; }
[[ "$MAX_SECONDS" =~ ^[0-9]+$ ]] && (( MAX_SECONDS <= 20400 )) || { echo "Bad maximum." >&2; exit 1; }
NOW=$(date -u +%s)
END=$(date -u -d "$END_UTC" +%s)
(( END > NOW )) || { echo "The watch end $END_UTC has passed." >&2; exit 1; }
(( END - NOW <= MAX_SECONDS )) || END=$(( NOW + MAX_SECONDS ))

# Error labels from billing, Founding Member, payments and tax code (console.error / console.warn), plus database
# query failures. Only these labels are counted.
TAG_RE='founding_member_[a-z_]+|founding_badge_[a-z_]+|billing_[a-z_]+|cashfree_[a-z_]*webhook_failed|payment_[a-z_]+_failed|payment_history_unavailable|payments_[a-z_]+|tax_[a-z_]+_failed|database_query_failed'
FILTER='?founding_member_ ?founding_badge_ ?billing_ ?cashfree_ ?payment_ ?payments_ ?tax_ ?database_query_failed'

aws ecs describe-services --region "$AWS_REGION" --cluster "$ECS_CLUSTER" --services "$ECS_SERVICE" --output json > /tmp/fmlw-service.json
PRIMARY_CREATED_AT=$(jq -r '[.services[0].deployments[] | select(.status == "PRIMARY")][0].createdAt // empty' /tmp/fmlw-service.json)
[[ -n "$PRIMARY_CREATED_AT" ]]
START_MS=$(( ( $(date -d "$PRIMARY_CREATED_AT" +%s) - 30 ) * 1000 ))
aws ecs describe-task-definition --region "$AWS_REGION" --task-definition "$ECS_TASK_DEFINITION" --query taskDefinition --output json > /tmp/fmlw-task.json
LOG_GROUP=$(jq -r --arg NAME "$ECS_CONTAINER_NAME" '.containerDefinitions[] | select(.name == $NAME) | .logConfiguration.options["awslogs-group"] // empty' /tmp/fmlw-task.json)
[[ -n "$LOG_GROUP" ]]
echo "FM_LOG_WATCH_START window_start=$(date -u -d "@$(( START_MS / 1000 ))" +%Y-%m-%dT%H:%M:%SZ) end=$(date -u -d "@$END" +%Y-%m-%dT%H:%M:%SZ) interval=${INTERVAL}s"

PREVIOUS=""
CYCLE=0
while :; do
  CYCLE=$(( CYCLE + 1 ))
  (( CYCLE == 1 )) || sign_in
  aws logs filter-log-events --region "$AWS_REGION" --log-group-name "$LOG_GROUP" --start-time "$START_MS" \
    --filter-pattern "$FILTER" --output json > /tmp/fmlw-events.json
  # tag<TAB>class name (or -)<TAB>count<TAB>first<TAB>last, labels and class names only.
  CURRENT=$(jq -r --arg re "$TAG_RE" '
    [ .events[]
      | (.message | [match($re)] | first | .string) as $tag
      | select($tag != null)
      | { tag: $tag,
          name: ((.message | [match("name[\"'"'"']?:\\s*[\"'"'"']([A-Za-z]{1,60}Error)[\"'"'"']")] | first | .captures[0].string) // "-"),
          ts: ((.timestamp / 1000) | floor) } ]
    | group_by([.tag, .name])[]
    | [.[0].tag, .[0].name, (length | tostring), (map(.ts) | min | todate), (map(.ts) | max | todate)]
    | @tsv' /tmp/fmlw-events.json | sort)
  TOTAL=$(awk -F'\t' '{ s += $3 } END { print s + 0 }' <<<"$CURRENT")
  echo "FM_LOG_WATCH_CYCLE n=$CYCLE at=$(date -u +%Y-%m-%dT%H:%M:%SZ) labelled_errors=$TOTAL"
  while IFS=$'\t' read -r tag name count first last; do
    [[ -n "${tag:-}" ]] || continue
    echo "FM_LOG_WATCH_COUNT label=$tag class=$name count=$count first=$first last=$last"
    before=$(awk -F'\t' -v t="$tag" -v n="$name" '$1 == t && $2 == n { print $3 }' <<<"$PREVIOUS")
    if [[ "${before:-0}" != "$count" ]]; then
      echo "::warning::FM_LOG_WATCH_NEW label=$tag class=$name count=$count (was ${before:-0})"
    fi
  done <<<"$CURRENT"
  PREVIOUS="$CURRENT"
  NOW=$(date -u +%s)
  (( NOW + INTERVAL <= END )) || break
  sleep "$INTERVAL"
done
echo "FM_LOG_WATCH_COMPLETE cycles=$CYCLE"
