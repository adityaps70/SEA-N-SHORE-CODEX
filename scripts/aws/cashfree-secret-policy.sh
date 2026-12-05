#!/usr/bin/env bash
# Cashfree secret read for the outbox worker (Round 2 live test, 3 Dec): infra/aws/app/payments.tf. The ONLY changes
# this runner may make: create (or update in place) aws_iam_role_policy.outbox_worker_cashfree_secret, and keep
# aws_iam_role_policy.ecs_task_cashfree_secret as it is (an in-place update is allowed, nothing else). Both grant
# exactly secretsmanager:GetSecretValue on the owner-created secret sea-n-shore/staging/cashfree*. The outbox worker
# runs the hourly billing sweep, which needs the keys to raise merchant-mode charges. No secret value is ever read here.
# The action file holds "plan" or "apply-once".
set -euo pipefail
umask 077
export PATH="$HOME/bin:$PATH"
export AWS_PAGER=""

EXPECTED_ACCOUNT="310356785722"
AWS_REGION="${AWS_REGION:-ap-south-1}"
STATE_BUCKET="sea-n-shore-310356785722-ap-south-1-tfstate"
STATE_KEY="sea-n-shore/staging/terraform.tfstate"
APP_DIR="$PWD/infra/aws/app"
WEB_RESOURCE="aws_iam_role_policy.ecs_task_cashfree_secret"
OUTBOX_RESOURCE="aws_iam_role_policy.outbox_worker_cashfree_secret"
WEB_ROLE="sea-n-shore-staging-ecs-task"
OUTBOX_ROLE="sea-n-shore-staging-outbox-worker"
POLICY_NAME="sea-n-shore-staging-cashfree-secret-runtime"
SECRET_ARN_PATTERN="arn:aws:secretsmanager:ap-south-1:310356785722:secret:sea-n-shore/staging/cashfree*"
ACTION_FILE="scripts/aws/cashfree-secret-policy-action.txt"
SITE_URL_FILE="scripts/aws/public-site-url.txt"

[[ "${CASHFREE_SECRET_POLICY_EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || {
  echo "CASHFREE_SECRET_POLICY_EXPECTED_SHA must be an exact commit SHA." >&2
  exit 1
}
[[ "$(git rev-parse HEAD)" == "$CASHFREE_SECRET_POLICY_EXPECTED_SHA" ]]
[[ "$(git remote get-url origin)" == "https://github.com/adityaps70/SEA-N-SHORE-CODEX.git" ]]
git diff --quiet HEAD -- \
  infra/aws/app \
  scripts/aws/cashfree-secret-policy.sh \
  scripts/aws/cashfree-secret-policy-release.test.mjs \
  "$ACTION_FILE" "$SITE_URL_FILE"
[[ "$(aws sts get-caller-identity --query Account --output text)" == "$EXPECTED_ACCOUNT" ]]
source scripts/aws/bootstrap-terraform-lock.sh

ACTION="$(cut -d' ' -f1 < "$ACTION_FILE" | tr -d '[:space:]')"
case "$ACTION" in plan|apply-once) ;; *) echo "Unsupported Cashfree secret policy action." >&2; exit 1 ;; esac
PUBLIC_SITE_URL="$(tr -d '[:space:]' < "$SITE_URL_FILE")"
[[ "$PUBLIC_SITE_URL" =~ ^https://[a-z0-9.-]+$ ]] || { echo "$SITE_URL_FILE must hold one https origin." >&2; exit 1; }
export PUBLIC_SITE_URL

WORK_DIR="$(mktemp -d "$PWD/.cashfree-secret-policy.XXXXXXXX")"
trap 'rm -rf -- "$WORK_DIR"' EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM

aws s3api get-object --bucket "$STATE_BUCKET" --key "$STATE_KEY" --region "$AWS_REGION" "$WORK_DIR/state.json" > "$WORK_DIR/object.json"
jq -e '.lineage == "197a6fae-9997-636e-e52b-c3ac6da85d90"' "$WORK_DIR/state.json" >/dev/null

# The configuration needs its variables even for these targets; same values as the other guarded runners.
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
    -target="$WEB_RESOURCE" -target="$OUTBOX_RESOURCE" \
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
    .Statement[0].Sid == "ReadCashfreePaymentKeys" and
    .Statement[0].Effect == "Allow" and
    ([.Statement[0].Action] | flatten) == ["secretsmanager:GetSecretValue"] and
    ([.Statement[0].Resource] | flatten) == [$resource]' >/dev/null
}
live_summary() {
  local web outbox
  web="$(live_policy "$WEB_ROLE" | policy_matches && echo matches || echo missing_or_different)"
  outbox="$(live_policy "$OUTBOX_ROLE" | policy_matches && echo matches || echo missing_or_different)"
  echo "web_task=$web outbox_worker=$outbox"
}

echo "CASHFREE_SECRET_POLICY_LIVE_BEFORE $(live_summary)"
plan before
changes "$WORK_DIR/before.json" > "$WORK_DIR/changes-before.json"
jq -e --arg web "$WEB_RESOURCE" --arg outbox "$OUTBOX_RESOURCE" '
  all(.[];
    (.address == $outbox and (.change.actions == ["create"] or .change.actions == ["update"]))
    or (.address == $web and .change.actions == ["update"])
  )
' "$WORK_DIR/changes-before.json" >/dev/null || {
  echo "Cashfree secret policy plan contains unexpected changes." >&2
  jq '[.[] | {address, actions:.change.actions}]' "$WORK_DIR/changes-before.json" >&2
  exit 1
}
CHANGE_COUNT="$(jq 'length' "$WORK_DIR/changes-before.json")"
[[ "$CHANGE_COUNT" -le 2 ]]
jq -r '.[] | "CASHFREE_SECRET_POLICY_CHANGE \(.address) \(.change.actions | join(","))"' "$WORK_DIR/changes-before.json"
echo "CASHFREE_SECRET_POLICY_ACTION=$ACTION"
echo "CASHFREE_SECRET_POLICY_CHANGE_COUNT=$CHANGE_COUNT"
echo "CASHFREE_SECRET_POLICY_PLAN_VERIFIED=true"
echo "PLAN_SHA256=$(sha256sum "$WORK_DIR/before.tfplan" | cut -d' ' -f1)"

if [[ "$CHANGE_COUNT" == 0 ]]; then
  echo "CASHFREE_SECRET_POLICY_ALREADY_APPLIED=true"
  exit 0
fi
if [[ "$ACTION" == "plan" ]]; then
  echo "CASHFREE_SECRET_POLICY_PLAN_ONLY_NO_APPLY"
  exit 0
fi

[[ "$(bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1 | cut -f1)" == "$CASHFREE_SECRET_POLICY_EXPECTED_SHA" ]] || {
  echo "Branch moved after the Cashfree secret policy run started; refusing stale execution." >&2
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
[[ "$(changes "$WORK_DIR/after.json" | jq 'length')" == 0 ]] || { echo "Cashfree secret policies still differ after the apply." >&2; exit 1; }

live_policy "$WEB_ROLE" | policy_matches || { echo "The live web task Cashfree policy is not exactly the secret read." >&2; exit 1; }
live_policy "$OUTBOX_ROLE" | policy_matches || { echo "The live outbox worker Cashfree policy is not exactly the secret read." >&2; exit 1; }
echo "CASHFREE_SECRET_POLICY_LIVE_AFTER $(live_summary)"

terraform -chdir="$APP_DIR" state pull > "$WORK_DIR/state-after.json"
for name in ecs_task_cashfree_secret outbox_worker_cashfree_secret; do
  COUNT="$(jq --arg name "$name" '[.resources[] | select(.mode=="managed" and .type=="aws_iam_role_policy" and .name==$name)] | length' "$WORK_DIR/state-after.json")"
  [[ "$COUNT" == "1" ]]
done
STATE_SERIAL_AFTER="$(jq -r '.serial' "$WORK_DIR/state-after.json")"
[[ "$STATE_SERIAL_AFTER" -gt "$STATE_SERIAL_BEFORE" ]]
echo "STATE_SERIAL_AFTER=$STATE_SERIAL_AFTER"
echo "CASHFREE_SECRET_POLICY_LIVE_POLICIES_MATCH_DESIRED=true"
echo "CASHFREE_SECRET_POLICY_APPLY_VERIFIED=true"
