#!/usr/bin/env bash
# Sign-up protection (owner, 1 Dec) guarded infrastructure, infra/aws/app/signup-protection.tf. The ONLY changes this
# runner may make (scripts/aws/check-signup-protection-plan.py refuses anything else, deletes and replacements too):
#   - create random_password.signup_ticket_key and the three SSM SecureString parameters
#     /sea-n-shore/staging/signup/{turnstile-secret,test-run-key,ticket-key} (standard tier, AWS managed aws/ssm key;
#     turnstile-secret and test-run-key start as the placeholder and the owner sets them in the console);
#   - create (or update in place) the ECS execution role policy reading exactly those three (ssm:GetParameters) and
#     the PreSignUp Lambda role policy reading exactly the ticket key (ssm:GetParameter);
#   - update the PreSignUp Lambda in place: new code and its environment SIGNUP_TICKET_PARAMETER / SIGNUP_TICKET_MODE
#     (report: log only), nothing else. Its archive is read to compute the code hash.
# The web task gets the three values from the staging deploy (.github/workflows/aws-staging-deploy.yml), which
# refuses until these parameters exist. No parameter value is ever read or printed here.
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
ACTION_FILE="scripts/aws/signup-protection-infra-action.txt"
SITE_URL_FILE="scripts/aws/public-site-url.txt"
# report until the owner chooses enforce (a reviewed change to this line).
SIGNUP_TICKET_MODE="report"
PARAMETER_PREFIX="/sea-n-shore/staging/signup"
PARAMETER_ARN_PREFIX="arn:aws:ssm:ap-south-1:310356785722:parameter/sea-n-shore/staging/signup"
SIGN_UP_FUNCTION_NAME="sea-n-shore-staging-cognito-pre-sign-up-link"
EXECUTION_ROLE_NAME="sea-n-shore-staging-ecs-execution"
EXECUTION_POLICY_NAME="sea-n-shore-staging-signup-parameters"
LAMBDA_ROLE_NAME="sea-n-shore-staging-cognito-pre-sign-up-link"
LAMBDA_POLICY_NAME="sea-n-shore-staging-cognito-pre-sign-up-ticket-key"
TARGETS=(
  random_password.signup_ticket_key
  aws_ssm_parameter.signup_turnstile_secret
  aws_ssm_parameter.signup_test_run_key
  aws_ssm_parameter.signup_ticket_key
  aws_iam_role_policy.ecs_execution_signup_parameters
  aws_iam_role_policy.cognito_pre_sign_up_ticket_key
  aws_lambda_function.cognito_pre_sign_up_link
)
[[ "${SIGNUP_PROTECTION_INFRA_EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || {
  echo "SIGNUP_PROTECTION_INFRA_EXPECTED_SHA must be an exact commit SHA." >&2
  exit 1
}
[[ "$(git rev-parse HEAD)" == "$SIGNUP_PROTECTION_INFRA_EXPECTED_SHA" ]]
[[ "$(git remote get-url origin)" == "https://github.com/adityaps70/SEA-N-SHORE-CODEX.git" ]]
git diff --quiet HEAD -- infra/aws/app scripts/aws/signup-protection-infra.sh scripts/aws/check-signup-protection-plan.py "$ACTION_FILE" "$SITE_URL_FILE"
[[ "$(aws sts get-caller-identity --query Account --output text)" == "$EXPECTED_ACCOUNT" ]]
source scripts/aws/bootstrap-terraform-lock.sh
ACTION="$(cut -d' ' -f1 < "$ACTION_FILE" | tr -d '[:space:]')"
case "$ACTION" in plan|apply-once) ;; *) echo "Unsupported sign-up protection infrastructure action." >&2; exit 1 ;; esac
PUBLIC_SITE_URL="$(tr -d '[:space:]' < "$SITE_URL_FILE")"
[[ "$PUBLIC_SITE_URL" =~ ^https://[a-z0-9.-]+$ ]] || { echo "$SITE_URL_FILE must hold one https origin." >&2; exit 1; }
export PUBLIC_SITE_URL
WORK_DIR="$(mktemp -d "$PWD/.signup-protection-infra.XXXXXXXX")"
trap 'rm -rf -- "$WORK_DIR"' EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM
aws s3api get-object --bucket "$STATE_BUCKET" --key "$STATE_KEY" --region "$AWS_REGION" "$WORK_DIR/state.json" > "$WORK_DIR/object.json"
jq -e '.lineage == "197a6fae-9997-636e-e52b-c3ac6da85d90"' "$WORK_DIR/state.json" >/dev/null
# The configuration needs its variables even for these targets; same values as the account security runner, and the
# ticket mode pinned above.
python3 - "$WORK_DIR/state.json" "$WORK_DIR/variables.json" "$SIGNUP_TICKET_MODE" <<'PY'
import json, os, sys
state_path, output_path, ticket_mode = sys.argv[1:]
with open(state_path) as f:
    resources = json.load(f)['resources']
def attrs(kind, name):
    matches = [r for r in resources if r.get('mode') == 'managed' and r.get('type') == kind and r.get('name') == name]
    assert len(matches) == 1 and len(matches[0].get('instances') or []) == 1, f'{kind}.{name}'
    return matches[0]['instances'][0]['attributes']
web = attrs('aws_ecs_task_definition', 'web')
image = next(c for c in json.loads(web['container_definitions']) if c['name'] == 'web')['image']
with open(output_path, 'w') as f:
    json.dump({
        'image_tag': image.rsplit(':', 1)[1],
        'site_url': os.environ['PUBLIC_SITE_URL'],
        'aurora_engine_version': attrs('aws_rds_cluster', 'aurora')['engine_version'],
        'signup_ticket_mode': ticket_mode,
    }, f)
PY
terraform -chdir="$APP_DIR" init -input=false -no-color \
  -backend-config="bucket=$STATE_BUCKET" -backend-config="key=$STATE_KEY" \
  -backend-config="region=$AWS_REGION" -backend-config=use_lockfile=true > "$WORK_DIR/init.log"
PLAN_ARGS=()
for target in "${TARGETS[@]}"; do PLAN_ARGS+=("-target=$target"); done
plan() {
  # Bounded like every host plan: interrupted and retried once if it hangs (scripts/aws/bootstrap-terraform-lock.sh).
  terraform_plan_bounded "$WORK_DIR/$1.log" -chdir="$APP_DIR" plan -input=false -no-color -lock-timeout=60s \
    "${PLAN_ARGS[@]}" -var-file="$WORK_DIR/variables.json" -out="$WORK_DIR/$1.tfplan"
  terraform -chdir="$APP_DIR" show -json "$WORK_DIR/$1.tfplan" > "$WORK_DIR/$1.json"
}
# Prints the addresses and actions; exits non-zero for anything but "no change" or the allowed changes.
classify() {
  python3 scripts/aws/check-signup-protection-plan.py "$1" "$SIGNUP_TICKET_MODE"
}

# Names, types, tiers and versions only (a version above 1 means the owner has set the value); never a value.
live_parameters() {
  aws ssm describe-parameters --region "$AWS_REGION" \
    --parameter-filters "Key=Name,Option=Equals,Values=$PARAMETER_PREFIX/turnstile-secret,$PARAMETER_PREFIX/test-run-key,$PARAMETER_PREFIX/ticket-key" \
    --query 'Parameters[].[Name,Type,Tier,Version]' --output text | sort
}
policy_document() {
  aws iam get-role-policy --role-name "$1" --policy-name "$2" --query PolicyDocument --output json 2>/dev/null || echo null
}
live_state() {
  local parameters execution lambda_policy lambda_env
  parameters="$(live_parameters | awk 'NF { printf "%s:%s:%s:v%s ", $1, $2, $3, $4 }')"
  execution="$(policy_document "$EXECUTION_ROLE_NAME" "$EXECUTION_POLICY_NAME" | jq -c 'if . == null then "missing" else [.Statement[] | (.Action | if type == "array" then .[] else . end)] | sort end')"
  lambda_policy="$(policy_document "$LAMBDA_ROLE_NAME" "$LAMBDA_POLICY_NAME" | jq -c 'if . == null then "missing" else [.Statement[] | (.Action | if type == "array" then .[] else . end)] | sort end')"
  lambda_env="$(aws lambda get-function-configuration --region "$AWS_REGION" --function-name "$SIGN_UP_FUNCTION_NAME" \
    --query '[Environment.Variables.SIGNUP_TICKET_PARAMETER, Environment.Variables.SIGNUP_TICKET_MODE]' --output text)"
  echo "parameters=[${parameters% }] execution_policy=$execution lambda_policy=$lambda_policy lambda_env=$(tr '\t' ',' <<<"$lambda_env")"
}

echo "SIGNUP_PROTECTION_LIVE_BEFORE $(live_state)"
plan before
CLASSIFICATION="$(classify "$WORK_DIR/before.json")"
echo "$CLASSIFICATION"
echo "SIGNUP_PROTECTION_PLAN_VERIFIED=true"
echo "STATE_SERIAL_BEFORE=$(jq -r '.serial' "$WORK_DIR/state.json")"
echo "SIGNUP_PROTECTION_INFRA_ACTION=$ACTION"
echo "SIGNUP_PROTECTION_TICKET_MODE=$SIGNUP_TICKET_MODE"
echo "PLAN_SHA256=$(sha256sum "$WORK_DIR/before.tfplan" | cut -d' ' -f1)"

if grep -qx 'SIGNUP_PROTECTION_PLAN=NO_CHANGES' <<<"$CLASSIFICATION"; then
  echo "SIGNUP_PROTECTION_ALREADY_APPLIED=true"
  exit 0
fi
if [[ "$ACTION" == "plan" ]]; then
  echo "SIGNUP_PROTECTION_INFRA_PLAN_ONLY_NO_APPLY"
  exit 0
fi

[[ "$(bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1 | cut -f1)" == "$SIGNUP_PROTECTION_INFRA_EXPECTED_SHA" ]] || {
  echo "Branch moved after the sign-up protection run started; refusing stale execution." >&2
  exit 1
}
[[ "$(aws s3api get-bucket-versioning --bucket "$STATE_BUCKET" --query Status --output text)" == Enabled ]]
STATE_BACKUP_VERSION="$(jq -r '.VersionId // empty' "$WORK_DIR/object.json")"
[[ -n "$STATE_BACKUP_VERSION" ]]
echo "STATE_BACKUP_VERSION=$STATE_BACKUP_VERSION"

# Apply exactly the plan that was classified.
terraform -chdir="$APP_DIR" apply -input=false -no-color -lock-timeout=60s "$WORK_DIR/before.tfplan" > "$WORK_DIR/apply.log"

plan after
classify "$WORK_DIR/after.json" | grep -qx 'SIGNUP_PROTECTION_PLAN=NO_CHANGES' || { echo "Sign-up protection resources still differ after the apply." >&2; exit 1; }

# Live evidence, names and permissions only.
[[ "$(live_parameters | awk '$2 == "SecureString" && $3 == "Standard" { n++ } END { print n + 0 }')" == 3 ]] || {
  echo "The three sign-up protection parameters are not all standard-tier SecureStrings." >&2
  exit 1
}
echo "SIGNUP_PROTECTION_PARAMETERS_VERIFIED=true"
policy_document "$EXECUTION_ROLE_NAME" "$EXECUTION_POLICY_NAME" | jq -e --arg p "$PARAMETER_ARN_PREFIX" '
  (.Statement | length) == 1
  and ([.Statement[0].Action] | flatten) == ["ssm:GetParameters"]
  and ([.Statement[0].Resource] | flatten | sort) == ([$p + "/test-run-key", $p + "/ticket-key", $p + "/turnstile-secret"] | sort)' >/dev/null || {
  echo "The live ECS execution role policy is not exactly ssm:GetParameters on the three parameters." >&2
  exit 1
}
echo "ECS_EXECUTION_SIGNUP_POLICY_VERIFIED=true"
policy_document "$LAMBDA_ROLE_NAME" "$LAMBDA_POLICY_NAME" | jq -e --arg p "$PARAMETER_ARN_PREFIX" '
  (.Statement | length) == 1
  and ([.Statement[0].Action] | flatten) == ["ssm:GetParameter"]
  and ([.Statement[0].Resource] | flatten) == [$p + "/ticket-key"]' >/dev/null || {
  echo "The live PreSignUp Lambda policy is not exactly ssm:GetParameter on the ticket key." >&2
  exit 1
}
echo "PRE_SIGN_UP_TICKET_KEY_POLICY_VERIFIED=true"
aws lambda wait function-updated --region "$AWS_REGION" --function-name "$SIGN_UP_FUNCTION_NAME"
LIVE_AFTER="$(live_state)"
grep -q " lambda_env=$PARAMETER_PREFIX/ticket-key,$SIGNUP_TICKET_MODE$" <<<"$LIVE_AFTER" || {
  echo "The live PreSignUp Lambda environment is not the ticket key and mode $SIGNUP_TICKET_MODE." >&2
  exit 1
}
echo "SIGNUP_PROTECTION_LIVE_AFTER $LIVE_AFTER"
[[ "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 30 "${PUBLIC_SITE_URL%/}/api/health/live")" == 200 ]]
echo "PUBLIC_SITE_LIVE_VERIFIED=true"
echo "SIGNUP_PROTECTION_INFRA_APPLY_VERIFIED=true"
