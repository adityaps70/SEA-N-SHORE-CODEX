#!/usr/bin/env bash
# Sign in with Apple for the mobile app (first January 2027 deploy), guarded infrastructure: infra/aws/app/apple-sign-in.tf
# and the two auth.tf lines it needs. The ONLY changes this runner may make (scripts/aws/check-apple-sign-in-plan.py
# refuses anything else in the Terraform plan, deletes and replacements too):
#   - create random_password.apple_sign_in_proof_key and the four SSM SecureString parameters
#     /sea-n-shore/staging/apple-sign-in/{proof-key,private-key,team-id,key-id} (standard tier, AWS managed aws/ssm key;
#     private-key, team-id and key-id start as the placeholder and the owner sets them in the AWS console);
#   - create (or update in place) the ECS execution role policy reading exactly those four (ssm:GetParameters);
#   - create the CUSTOM_AUTH Lambda sea-n-shore-staging-cognito-apple-custom-auth with its role, logs attachment, proof
#     key read policy (ssm:GetParameter on the proof key only), 14-day log group and Cognito invoke permission;
#   - update the user pool in place: its lambda_config gains exactly define/create/verify auth challenge = that Lambda;
#     every other pool setting (the PreSignUp link, the Resend email sender, everything else) stays as it is;
#   - update the mobile client in place: explicit_auth_flows gains exactly ALLOW_CUSTOM_AUTH. The web client is not
#     touched and never allows custom auth.
# The web task gets the four values from the staging deploy (.github/workflows/aws-staging-deploy.yml) only once the
# owner sets the repository variable APPLE_SIGN_IN_READY=true. No parameter value is ever read or printed here.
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
ACTION_FILE="scripts/aws/apple-sign-in-infra-action.txt"
SITE_URL_FILE="scripts/aws/public-site-url.txt"
PARAMETER_PREFIX="/sea-n-shore/staging/apple-sign-in"
PARAMETER_ARN_PREFIX="arn:aws:ssm:ap-south-1:310356785722:parameter/sea-n-shore/staging/apple-sign-in"
FUNCTION_NAME="sea-n-shore-staging-cognito-apple-custom-auth"
FUNCTION_ARN="arn:aws:lambda:ap-south-1:310356785722:function:sea-n-shore-staging-cognito-apple-custom-auth"
EXECUTION_ROLE_NAME="sea-n-shore-staging-ecs-execution"
EXECUTION_POLICY_NAME="sea-n-shore-staging-apple-sign-in-parameters"
LAMBDA_ROLE_NAME="sea-n-shore-staging-cognito-apple-custom-auth"
LAMBDA_POLICY_NAME="sea-n-shore-staging-cognito-apple-custom-auth-proof-key"
TARGETS=(
  random_password.apple_sign_in_proof_key
  aws_ssm_parameter.apple_sign_in_proof_key
  aws_ssm_parameter.apple_sign_in_private_key
  aws_ssm_parameter.apple_sign_in_team_id
  aws_ssm_parameter.apple_sign_in_key_id
  aws_iam_role_policy.ecs_execution_apple_sign_in_parameters
  aws_iam_role.cognito_apple_custom_auth
  aws_iam_role_policy_attachment.cognito_apple_custom_auth_logs
  aws_iam_role_policy.cognito_apple_custom_auth_proof_key
  aws_cloudwatch_log_group.cognito_apple_custom_auth
  aws_lambda_function.cognito_apple_custom_auth
  aws_lambda_permission.cognito_apple_custom_auth
  aws_cognito_user_pool.app
  aws_cognito_user_pool_client.mobile
)
[[ "${APPLE_SIGN_IN_INFRA_EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || {
  echo "APPLE_SIGN_IN_INFRA_EXPECTED_SHA must be an exact commit SHA." >&2
  exit 1
}
[[ "$(git rev-parse HEAD)" == "$APPLE_SIGN_IN_INFRA_EXPECTED_SHA" ]]
[[ "$(git remote get-url origin)" == "https://github.com/adityaps70/SEA-N-SHORE-CODEX.git" ]]
git diff --quiet HEAD -- infra/aws/app scripts/aws/apple-sign-in-infra.sh scripts/aws/check-apple-sign-in-plan.py "$ACTION_FILE" "$SITE_URL_FILE"
[[ "$(aws sts get-caller-identity --query Account --output text)" == "$EXPECTED_ACCOUNT" ]]
source scripts/aws/bootstrap-terraform-lock.sh
ACTION="$(cut -d' ' -f1 < "$ACTION_FILE" | tr -d '[:space:]')"
case "$ACTION" in plan|apply-once) ;; *) echo "Unsupported Sign in with Apple infrastructure action." >&2; exit 1 ;; esac
PUBLIC_SITE_URL="$(tr -d '[:space:]' < "$SITE_URL_FILE")"
[[ "$PUBLIC_SITE_URL" =~ ^https://[a-z0-9.-]+$ ]] || { echo "$SITE_URL_FILE must hold one https origin." >&2; exit 1; }
export PUBLIC_SITE_URL
WORK_DIR="$(mktemp -d "$PWD/.apple-sign-in-infra.XXXXXXXX")"
trap 'rm -rf -- "$WORK_DIR"' EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM
aws s3api get-object --bucket "$STATE_BUCKET" --key "$STATE_KEY" --region "$AWS_REGION" "$WORK_DIR/state.json" > "$WORK_DIR/object.json"
jq -e '.lineage == "197a6fae-9997-636e-e52b-c3ac6da85d90"' "$WORK_DIR/state.json" >/dev/null
# The configuration needs its variables even for these targets; same values as the mobile edge runner. The pool's
# PreSignUp Lambda is in the targeted graph, so its ticket mode is kept exactly as applied (read from state, report or
# enforce): this runner never changes it. The pool and mobile client ids stay in files, never in the output.
python3 - "$WORK_DIR/state.json" "$WORK_DIR/variables.json" "$WORK_DIR/pool-id" "$WORK_DIR/mobile-client-id" "$WORK_DIR/web-client-id" <<'PY'
import json, os, sys
state_path, output_path, pool_path, mobile_path, web_path = sys.argv[1:]
with open(state_path) as f:
    resources = json.load(f)['resources']
def attrs(kind, name):
    matches = [r for r in resources if r.get('mode') == 'managed' and r.get('type') == kind and r.get('name') == name]
    assert len(matches) == 1 and len(matches[0].get('instances') or []) == 1, f'{kind}.{name}'
    return matches[0]['instances'][0]['attributes']
web = attrs('aws_ecs_task_definition', 'web')
image = next(c for c in json.loads(web['container_definitions']) if c['name'] == 'web')['image']
pre_sign_up = attrs('aws_lambda_function', 'cognito_pre_sign_up_link')
ticket_mode = ((pre_sign_up.get('environment') or [{}])[0].get('variables') or {}).get('SIGNUP_TICKET_MODE')
assert ticket_mode in ('report', 'enforce'), 'the PreSignUp ticket mode in state is not report or enforce'
with open(output_path, 'w') as f:
    json.dump({
        'image_tag': image.rsplit(':', 1)[1],
        'site_url': os.environ['PUBLIC_SITE_URL'],
        'aurora_engine_version': attrs('aws_rds_cluster', 'aurora')['engine_version'],
        'signup_ticket_mode': ticket_mode,
    }, f)
for path, value in ((pool_path, attrs('aws_cognito_user_pool', 'app')['id']),
                    (mobile_path, attrs('aws_cognito_user_pool_client', 'mobile')['id']),
                    (web_path, attrs('aws_cognito_user_pool_client', 'web')['id'])):
    assert value, path
    with open(path, 'w') as f:
        f.write(value)
PY
POOL_ID="$(cat "$WORK_DIR/pool-id")"
MOBILE_CLIENT_ID="$(cat "$WORK_DIR/mobile-client-id")"
WEB_CLIENT_ID="$(cat "$WORK_DIR/web-client-id")"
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
  python3 scripts/aws/check-apple-sign-in-plan.py "$1"
}

# Names, types, tiers and versions only (a version above 1 means the owner has set the value); never a value.
live_parameters() {
  aws ssm describe-parameters --region "$AWS_REGION" \
    --parameter-filters "Key=Name,Option=Equals,Values=$PARAMETER_PREFIX/proof-key,$PARAMETER_PREFIX/private-key,$PARAMETER_PREFIX/team-id,$PARAMETER_PREFIX/key-id" \
    --query 'Parameters[].[Name,Type,Tier,Version]' --output text | sort
}
policy_document() {
  aws iam get-role-policy --role-name "$1" --policy-name "$2" --query PolicyDocument --output json 2>/dev/null || echo null
}
# Which pool triggers point at the Apple Lambda, and whether the PreSignUp trigger is set: true/false only, no ARNs.
pool_triggers() {
  aws cognito-idp describe-user-pool --region "$AWS_REGION" --user-pool-id "$POOL_ID" --query 'UserPool.LambdaConfig' --output json |
    jq -c --arg f "$FUNCTION_ARN" '{define: (.DefineAuthChallenge == $f), create: (.CreateAuthChallenge == $f), verify: (.VerifyAuthChallengeResponse == $f), pre_sign_up: (.PreSignUp != null)}'
}
client_flows() {
  aws cognito-idp describe-user-pool-client --region "$AWS_REGION" --user-pool-id "$POOL_ID" --client-id "$1" \
    --query 'UserPoolClient.ExplicitAuthFlows' --output json | jq -c 'sort'
}
live_state() {
  local parameters execution lambda_policy function
  parameters="$(live_parameters | awk 'NF { printf "%s:%s:%s:v%s ", $1, $2, $3, $4 }')"
  execution="$(policy_document "$EXECUTION_ROLE_NAME" "$EXECUTION_POLICY_NAME" | jq -c 'if . == null then "missing" else [.Statement[] | (.Action | if type == "array" then .[] else . end)] | sort end')"
  lambda_policy="$(policy_document "$LAMBDA_ROLE_NAME" "$LAMBDA_POLICY_NAME" | jq -c 'if . == null then "missing" else [.Statement[] | (.Action | if type == "array" then .[] else . end)] | sort end')"
  function="$(aws lambda get-function-configuration --region "$AWS_REGION" --function-name "$FUNCTION_NAME" --query Runtime --output text 2>/dev/null || echo missing)"
  echo "parameters=[${parameters% }] execution_policy=$execution lambda_policy=$lambda_policy lambda=$function pool_triggers=$(pool_triggers) mobile_flows=$(client_flows "$MOBILE_CLIENT_ID") web_flows=$(client_flows "$WEB_CLIENT_ID")"
}

LIVE_BEFORE="$(live_state)"
echo "APPLE_SIGN_IN_LIVE_BEFORE $LIVE_BEFORE"
plan before
CLASSIFICATION="$(classify "$WORK_DIR/before.json")"
echo "$CLASSIFICATION"
echo "APPLE_SIGN_IN_PLAN_VERIFIED=true"
echo "STATE_SERIAL_BEFORE=$(jq -r '.serial' "$WORK_DIR/state.json")"
echo "APPLE_SIGN_IN_INFRA_ACTION=$ACTION"
echo "PLAN_SHA256=$(sha256sum "$WORK_DIR/before.tfplan" | cut -d' ' -f1)"

if grep -qx 'APPLE_SIGN_IN_PLAN=NO_CHANGES' <<<"$CLASSIFICATION"; then
  echo "APPLE_SIGN_IN_ALREADY_APPLIED=true"
  exit 0
fi
if [[ "$ACTION" == "plan" ]]; then
  echo "APPLE_SIGN_IN_INFRA_PLAN_ONLY_NO_APPLY"
  exit 0
fi

[[ "$(bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1 | cut -f1)" == "$APPLE_SIGN_IN_INFRA_EXPECTED_SHA" ]] || {
  echo "Branch moved after the Sign in with Apple run started; refusing stale execution." >&2
  exit 1
}
[[ "$(aws s3api get-bucket-versioning --bucket "$STATE_BUCKET" --query Status --output text)" == Enabled ]]
STATE_BACKUP_VERSION="$(jq -r '.VersionId // empty' "$WORK_DIR/object.json")"
[[ -n "$STATE_BACKUP_VERSION" ]]
echo "STATE_BACKUP_VERSION=$STATE_BACKUP_VERSION"

# Apply exactly the plan that was classified.
terraform -chdir="$APP_DIR" apply -input=false -no-color -lock-timeout=60s "$WORK_DIR/before.tfplan" > "$WORK_DIR/apply.log"

plan after
classify "$WORK_DIR/after.json" | grep -qx 'APPLE_SIGN_IN_PLAN=NO_CHANGES' || { echo "Sign in with Apple resources still differ after the apply." >&2; exit 1; }

# Live evidence, names, permissions and true/false only.
[[ "$(live_parameters | awk '$2 == "SecureString" && $3 == "Standard" { n++ } END { print n + 0 }')" == 4 ]] || {
  echo "The four Sign in with Apple parameters are not all standard-tier SecureStrings." >&2
  exit 1
}
echo "APPLE_SIGN_IN_PARAMETERS_VERIFIED=true"
policy_document "$EXECUTION_ROLE_NAME" "$EXECUTION_POLICY_NAME" | jq -e --arg p "$PARAMETER_ARN_PREFIX" '
  (.Statement | length) == 1
  and ([.Statement[0].Action] | flatten) == ["ssm:GetParameters"]
  and ([.Statement[0].Resource] | flatten | sort) == ([$p + "/key-id", $p + "/private-key", $p + "/proof-key", $p + "/team-id"] | sort)' >/dev/null || {
  echo "The live ECS execution role policy is not exactly ssm:GetParameters on the four parameters." >&2
  exit 1
}
echo "ECS_EXECUTION_APPLE_SIGN_IN_POLICY_VERIFIED=true"
policy_document "$LAMBDA_ROLE_NAME" "$LAMBDA_POLICY_NAME" | jq -e --arg p "$PARAMETER_ARN_PREFIX" '
  (.Statement | length) == 1
  and ([.Statement[0].Action] | flatten) == ["ssm:GetParameter"]
  and ([.Statement[0].Resource] | flatten) == [$p + "/proof-key"]' >/dev/null || {
  echo "The live Apple custom auth Lambda policy is not exactly ssm:GetParameter on the proof key." >&2
  exit 1
}
echo "APPLE_CUSTOM_AUTH_PROOF_KEY_POLICY_VERIFIED=true"
aws lambda wait function-active-v2 --region "$AWS_REGION" --function-name "$FUNCTION_NAME"
aws lambda get-function-configuration --region "$AWS_REGION" --function-name "$FUNCTION_NAME" --output json | jq -e --arg p "$PARAMETER_PREFIX/proof-key" '
  .Runtime == "nodejs22.x" and .Handler == "cognito-apple-custom-auth.handler" and .Timeout == 5
  and (.Environment.Variables | keys) == ["APPLE_PROOF_PARAMETER"] and .Environment.Variables.APPLE_PROOF_PARAMETER == $p' >/dev/null || {
  echo "The live Apple custom auth Lambda is not the reviewed runtime, handler, timeout and environment." >&2
  exit 1
}
echo "APPLE_CUSTOM_AUTH_LAMBDA_VERIFIED=true"
# Two harmless invocations with a made-up user name (no member, no Cognito call): the first step asks for the custom
# challenge, and a wrong answer is refused. Only true/false is printed.
invoke() {
  aws lambda invoke --region "$AWS_REGION" --function-name "$FUNCTION_NAME" --cli-binary-format raw-in-base64-out \
    --payload "$1" "$WORK_DIR/invoke.json" --query FunctionError --output text > "$WORK_DIR/invoke-error.txt"
  [[ "$(tr -d '[:space:]' < "$WORK_DIR/invoke-error.txt")" == None ]] || { echo "The Apple custom auth Lambda returned an error." >&2; exit 1; }
}
invoke '{"triggerSource":"DefineAuthChallenge_Authentication","userName":"apple-infra-smoke","request":{"session":[]},"response":{}}'
jq -e '.response.challengeName == "CUSTOM_CHALLENGE" and .response.issueTokens == false and .response.failAuthentication == false' "$WORK_DIR/invoke.json" >/dev/null || {
  echo "The Apple custom auth Lambda did not ask for the custom challenge." >&2
  exit 1
}
invoke '{"triggerSource":"VerifyAuthChallengeResponse_Authentication","userName":"apple-infra-smoke","request":{"privateChallengeParameters":{"challenge":"apple-infra-smoke"},"challengeAnswer":"v1.0000000000000.wrong"},"response":{}}'
jq -e '.response.answerCorrect == false' "$WORK_DIR/invoke.json" >/dev/null || {
  echo "The Apple custom auth Lambda did not refuse a wrong answer." >&2
  exit 1
}
echo "APPLE_CUSTOM_AUTH_SMOKE_VERIFIED=true"
[[ "$(pool_triggers)" == '{"define":true,"create":true,"verify":true,"pre_sign_up":true}' ]] || {
  echo "The live user pool's custom auth triggers are not the Apple Lambda, or its PreSignUp trigger is gone." >&2
  exit 1
}
echo "USER_POOL_APPLE_TRIGGERS_VERIFIED=true"
# Refresh token rotation is on, so Cognito has no ALLOW_REFRESH_TOKEN_AUTH here (scripts/aws/refresh-rotation-infra.sh).
[[ "$(client_flows "$MOBILE_CLIENT_ID")" == '["ALLOW_CUSTOM_AUTH","ALLOW_USER_PASSWORD_AUTH","ALLOW_USER_SRP_AUTH"]' ]] || {
  echo "The live mobile client does not allow exactly custom auth, password and SRP sign-in." >&2
  exit 1
}
echo "MOBILE_CLIENT_CUSTOM_AUTH_VERIFIED=true"
WEB_FLOWS_AFTER="$(client_flows "$WEB_CLIENT_ID")"
[[ "$WEB_FLOWS_AFTER" == '["ALLOW_USER_PASSWORD_AUTH","ALLOW_USER_SRP_AUTH"]' && "$LIVE_BEFORE" == *" web_flows=$WEB_FLOWS_AFTER" ]] || {
  echo "The live web client's sign-in flows changed, or are not exactly password and SRP." >&2
  exit 1
}
echo "WEB_CLIENT_UNCHANGED_VERIFIED=true"
echo "APPLE_SIGN_IN_LIVE_AFTER $(live_state)"
[[ "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 30 "${PUBLIC_SITE_URL%/}/api/health/live")" == 200 ]]
echo "PUBLIC_SITE_LIVE_VERIFIED=true"
echo "APPLE_SIGN_IN_INFRA_APPLY_VERIFIED=true"
