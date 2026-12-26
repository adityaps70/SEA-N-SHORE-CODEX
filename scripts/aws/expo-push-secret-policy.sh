#!/usr/bin/env bash
# Expo push token read for the outbox worker (owner, 25 Dec 2026): infra/aws/app/expo-push.tf. The ONLY change this
# runner may make: create (or update in place) aws_iam_role_policy.outbox_worker_expo_push_secret, which grants the
# outbox worker exactly secretsmanager:GetSecretValue on the owner-created secret sea-n-shore/expo-push*. The worker
# sends the app pushes through Expo with that token. The web task gets nothing (it never sends). No secret value is
# ever read here. The action file holds "plan" or "apply-once".
set -euo pipefail
umask 077
export PATH="$HOME/bin:$PATH"
export AWS_PAGER=""

EXPECTED_ACCOUNT="310356785722"
AWS_REGION="${AWS_REGION:-ap-south-1}"
STATE_BUCKET="sea-n-shore-310356785722-ap-south-1-tfstate"
STATE_KEY="sea-n-shore/staging/terraform.tfstate"
APP_DIR="$PWD/infra/aws/app"
OUTBOX_RESOURCE="aws_iam_role_policy.outbox_worker_expo_push_secret"
OUTBOX_ROLE="sea-n-shore-staging-outbox-worker"
WEB_ROLE="sea-n-shore-staging-ecs-task"
POLICY_NAME="sea-n-shore-staging-expo-push-secret-runtime"
SECRET_ARN_PATTERN="arn:aws:secretsmanager:ap-south-1:310356785722:secret:sea-n-shore/expo-push*"
ACTION_FILE="scripts/aws/expo-push-secret-policy-action.txt"
SITE_URL_FILE="scripts/aws/public-site-url.txt"

[[ "${EXPO_PUSH_SECRET_POLICY_EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || {
  echo "EXPO_PUSH_SECRET_POLICY_EXPECTED_SHA must be an exact commit SHA." >&2
  exit 1
}
[[ "$(git rev-parse HEAD)" == "$EXPO_PUSH_SECRET_POLICY_EXPECTED_SHA" ]]
[[ "$(git remote get-url origin)" == "https://github.com/adityaps70/SEA-N-SHORE-CODEX.git" ]]
git diff --quiet HEAD -- \
  infra/aws/app \
  scripts/aws/expo-push-secret-policy.sh \
  scripts/aws/expo-push-secret-policy-release.test.mjs \
  "$ACTION_FILE" "$SITE_URL_FILE"
[[ "$(aws sts get-caller-identity --query Account --output text)" == "$EXPECTED_ACCOUNT" ]]
source scripts/aws/bootstrap-terraform-lock.sh

ACTION="$(cut -d' ' -f1 < "$ACTION_FILE" | tr -d '[:space:]')"
case "$ACTION" in plan|apply-once) ;; *) echo "Unsupported Expo push secret policy action." >&2; exit 1 ;; esac
PUBLIC_SITE_URL="$(tr -d '[:space:]' < "$SITE_URL_FILE")"
[[ "$PUBLIC_SITE_URL" =~ ^https://[a-z0-9.-]+$ ]] || { echo "$SITE_URL_FILE must hold one https origin." >&2; exit 1; }
export PUBLIC_SITE_URL

WORK_DIR="$(mktemp -d "$PWD/.expo-push-secret-policy.XXXXXXXX")"
trap 'rm -rf -- "$WORK_DIR"' EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM

aws s3api get-object --bucket "$STATE_BUCKET" --key "$STATE_KEY" --region "$AWS_REGION" "$WORK_DIR/state.json" > "$WORK_DIR/object.json"
jq -e '.lineage == "197a6fae-9997-636e-e52b-c3ac6da85d90"' "$WORK_DIR/state.json" >/dev/null

# The configuration needs its variables even for this target; same values as the other guarded runners.
python3 - "$WORK_DIR/state.json" "$WORK_DIR/variables.json" <<'PY'
import json, os, sys
state_path, output_path = sys.argv[1:]
with open(state_path) as f:
    resources = json.load(f)['resources']
def attrs(kind, name):
    matches = [r for r in resources if r.get('mode') == 'managed' and r.get('type') == kind and r.get('name') == name]
    assert len(matches) == 1 and len(matches[0].get('instances') or []) == 1, f'{kind}.{name}'
    return matches[0]['instances'][0]['attributes']
web = attrs('aws_ecs_task_definition', 'web')
image = next(c for c in json.loads(web['container_definitions']) if c['name'] == 'web')['image']
assert ':' in image.rsplit('/', 1)[-1], f'Expected tag-qualified web image, got {image}'
with open(output_path, 'w') as f:
    json.dump({
        'image_tag': image.rsplit(':', 1)[1],
        'site_url': os.environ['PUBLIC_SITE_URL'],
        'aurora_engine_version': attrs('aws_rds_cluster', 'aurora')['engine_version'],
    }, f)
PY

terraform -chdir="$APP_DIR" init -input=false -no-color \
  -backend-config="bucket=$STATE_BUCKET" -backend-config="key=$STATE_KEY" \
  -backend-config="region=$AWS_REGION" -backend-config=use_lockfile=true > "$WORK_DIR/init.log"

plan() {
  # Bounded like every host plan: interrupted and retried once if it hangs (scripts/aws/bootstrap-terraform-lock.sh).
  terraform_plan_bounded "$WORK_DIR/$1.log" -chdir="$APP_DIR" plan -input=false -no-color -lock-timeout=60s \
    -target="$OUTBOX_RESOURCE" \
    -var-file="$WORK_DIR/variables.json" -out="$WORK_DIR/$1.tfplan"
  terraform -chdir="$APP_DIR" show -json "$WORK_DIR/$1.tfplan" > "$WORK_DIR/$1.json"
}
changes() {
  jq '[.resource_changes[]? | select(.mode != "data") | select(.change.actions != ["no-op"])]' "$1"
}
# Names and permission shapes only.
live_policy() {
  aws iam get-role-policy --role-name "$1" --policy-name "$POLICY_NAME" --query PolicyDocument --output json 2>/dev/null || echo null
}
policy_matches() {
  jq -e --arg resource "$SECRET_ARN_PATTERN" '
    . != null and
    (.Statement | length) == 1 and
    .Statement[0].Sid == "ReadExpoPushAccessToken" and
    .Statement[0].Effect == "Allow" and
    ([.Statement[0].Action] | flatten) == ["secretsmanager:GetSecretValue"] and
    ([.Statement[0].Resource] | flatten) == [$resource]' >/dev/null
}
live_summary() {
  local outbox web
  outbox="$(live_policy "$OUTBOX_ROLE" | policy_matches && echo matches || echo missing_or_different)"
  web="$(live_policy "$WEB_ROLE" | jq -e '. == null' >/dev/null && echo absent || echo present)"
  echo "outbox_worker=$outbox web_task=$web"
}

echo "EXPO_PUSH_SECRET_POLICY_LIVE_BEFORE $(live_summary)"
plan before
changes "$WORK_DIR/before.json" > "$WORK_DIR/changes-before.json"
jq -e --arg outbox "$OUTBOX_RESOURCE" '
  all(.[];
    .address == $outbox and (.change.actions == ["create"] or .change.actions == ["update"])
  )
' "$WORK_DIR/changes-before.json" >/dev/null || {
  echo "Expo push secret policy plan contains unexpected changes." >&2
  jq '[.[] | {address, actions:.change.actions}]' "$WORK_DIR/changes-before.json" >&2
  exit 1
}
CHANGE_COUNT="$(jq 'length' "$WORK_DIR/changes-before.json")"
[[ "$CHANGE_COUNT" -le 1 ]]
jq -r '.[] | "EXPO_PUSH_SECRET_POLICY_CHANGE \(.address) \(.change.actions | join(","))"' "$WORK_DIR/changes-before.json"
echo "EXPO_PUSH_SECRET_POLICY_ACTION=$ACTION"
echo "EXPO_PUSH_SECRET_POLICY_CHANGE_COUNT=$CHANGE_COUNT"
echo "EXPO_PUSH_SECRET_POLICY_PLAN_VERIFIED=true"
echo "PLAN_SHA256=$(sha256sum "$WORK_DIR/before.tfplan" | cut -d' ' -f1)"

if [[ "$CHANGE_COUNT" == 0 ]]; then
  echo "EXPO_PUSH_SECRET_POLICY_ALREADY_APPLIED=true"
  exit 0
fi
if [[ "$ACTION" == "plan" ]]; then
  echo "EXPO_PUSH_SECRET_POLICY_PLAN_ONLY_NO_APPLY"
  exit 0
fi

[[ "$(bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1 | cut -f1)" == "$EXPO_PUSH_SECRET_POLICY_EXPECTED_SHA" ]] || {
  echo "Branch moved after the Expo push secret policy run started; refusing stale execution." >&2
  exit 1
}
[[ "$(aws s3api get-bucket-versioning --bucket "$STATE_BUCKET" --query Status --output text)" == Enabled ]]
STATE_BACKUP_VERSION="$(jq -r '.VersionId // empty' "$WORK_DIR/object.json")"
[[ -n "$STATE_BACKUP_VERSION" ]]
STATE_SERIAL_BEFORE="$(jq -r '.serial' "$WORK_DIR/state.json")"
echo "STATE_BACKUP_VERSION=$STATE_BACKUP_VERSION"
echo "STATE_SERIAL_BEFORE=$STATE_SERIAL_BEFORE"

# Apply exactly the plan that was checked.
terraform -chdir="$APP_DIR" apply -input=false -no-color -lock-timeout=60s "$WORK_DIR/before.tfplan" > "$WORK_DIR/apply.log"

plan after
[[ "$(changes "$WORK_DIR/after.json" | jq 'length')" == 0 ]] || { echo "The Expo push secret policy still differs after the apply." >&2; exit 1; }

live_policy "$OUTBOX_ROLE" | policy_matches || { echo "The live outbox worker Expo push policy is not exactly the secret read." >&2; exit 1; }
live_policy "$WEB_ROLE" | jq -e '. == null' >/dev/null || { echo "The web task role unexpectedly holds the Expo push policy." >&2; exit 1; }
echo "EXPO_PUSH_SECRET_POLICY_LIVE_AFTER $(live_summary)"

terraform -chdir="$APP_DIR" state pull > "$WORK_DIR/state-after.json"
COUNT="$(jq '[.resources[] | select(.mode=="managed" and .type=="aws_iam_role_policy" and .name=="outbox_worker_expo_push_secret")] | length' "$WORK_DIR/state-after.json")"
[[ "$COUNT" == "1" ]]
STATE_SERIAL_AFTER="$(jq -r '.serial' "$WORK_DIR/state-after.json")"
[[ "$STATE_SERIAL_AFTER" -gt "$STATE_SERIAL_BEFORE" ]]
echo "STATE_SERIAL_AFTER=$STATE_SERIAL_AFTER"
echo "EXPO_PUSH_SECRET_POLICY_LIVE_POLICIES_MATCH_DESIRED=true"
echo "EXPO_PUSH_SECRET_POLICY_APPLY_VERIFIED=true"
