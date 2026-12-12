#!/usr/bin/env bash
# SEO round 1 (10) guarded infrastructure, infra/aws/app/seo-google-secrets.tf. The ONLY changes this runner may make
# (scripts/aws/check-seo-google-secrets-plan.py refuses anything else in the Terraform plan, deletes and replacements
# too):
#   - create the four SSM SecureString parameters /sea-n-shore/staging/seo-google/{oauth-client-id,
#     oauth-client-secret,pagespeed-api-key,service-account-json} (standard tier, AWS managed aws/ssm key), each
#     starting as the placeholder; the owner pastes the real values in the AWS console;
#   - create (or update in place) the ECS execution role policy reading exactly those four and the token key
#     (ssm:GetParameters);
#   - on apply-once only, create /sea-n-shore/staging/seo-google/token-key ONCE, outside Terraform: a random value made
#     here (openssl rand -base64 48, 64 characters) written straight to a private file and handed to AWS from it. It is
#     never on a command line, never printed or logged, never read back, and never in the Terraform state. put-parameter
#     runs without the overwrite flag, so an existing token key is never replaced (that would mean connecting again).
# The web task and the outbox worker get the values from the staging deploy (.github/workflows/aws-staging-deploy.yml)
# once the owner sets the repository variable SEO_GOOGLE_READY=true. No parameter value is ever read or printed here.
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
ACTION_FILE="scripts/aws/seo-google-secrets-infra-action.txt"
SITE_URL_FILE="scripts/aws/public-site-url.txt"
PARAMETER_PREFIX="/sea-n-shore/staging/seo-google"
PARAMETER_ARN_PREFIX="arn:aws:ssm:ap-south-1:310356785722:parameter/sea-n-shore/staging/seo-google"
TOKEN_KEY_NAME="$PARAMETER_PREFIX/token-key"
EXECUTION_ROLE_NAME="sea-n-shore-staging-ecs-execution"
EXECUTION_POLICY_NAME="sea-n-shore-staging-seo-google-parameters"
TARGETS=(
  aws_ssm_parameter.seo_google_oauth_client_id
  aws_ssm_parameter.seo_google_oauth_client_secret
  aws_ssm_parameter.seo_google_pagespeed_api_key
  aws_ssm_parameter.seo_google_service_account_json
  aws_iam_role_policy.ecs_execution_seo_google_parameters
)
[[ "${SEO_GOOGLE_SECRETS_INFRA_EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || {
  echo "SEO_GOOGLE_SECRETS_INFRA_EXPECTED_SHA must be an exact commit SHA." >&2
  exit 1
}
[[ "$(git rev-parse HEAD)" == "$SEO_GOOGLE_SECRETS_INFRA_EXPECTED_SHA" ]]
[[ "$(git remote get-url origin)" == "https://github.com/adityaps70/SEA-N-SHORE-CODEX.git" ]]
git diff --quiet HEAD -- infra/aws/app scripts/aws/seo-google-secrets-infra.sh scripts/aws/check-seo-google-secrets-plan.py "$ACTION_FILE" "$SITE_URL_FILE"
[[ "$(aws sts get-caller-identity --query Account --output text)" == "$EXPECTED_ACCOUNT" ]]
source scripts/aws/bootstrap-terraform-lock.sh
ACTION="$(cut -d' ' -f1 < "$ACTION_FILE" | tr -d '[:space:]')"
case "$ACTION" in plan|apply-once) ;; *) echo "Unsupported SEO Google secrets infrastructure action." >&2; exit 1 ;; esac
PUBLIC_SITE_URL="$(tr -d '[:space:]' < "$SITE_URL_FILE")"
[[ "$PUBLIC_SITE_URL" =~ ^https://[a-z0-9.-]+$ ]] || { echo "$SITE_URL_FILE must hold one https origin." >&2; exit 1; }
export PUBLIC_SITE_URL
WORK_DIR="$(mktemp -d "$PWD/.seo-google-secrets-infra.XXXXXXXX")"
trap 'rm -rf -- "$WORK_DIR"' EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM
aws s3api get-object --bucket "$STATE_BUCKET" --key "$STATE_KEY" --region "$AWS_REGION" "$WORK_DIR/state.json" > "$WORK_DIR/object.json"
jq -e '.lineage == "197a6fae-9997-636e-e52b-c3ac6da85d90"' "$WORK_DIR/state.json" >/dev/null
# The configuration needs its variables even for these targets; same values as the sign-up protection runner.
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
  python3 scripts/aws/check-seo-google-secrets-plan.py "$1"
}

# Names, types, tiers and versions only (a version above 1 means the owner has set the value); never a value.
live_parameters() {
  aws ssm describe-parameters --region "$AWS_REGION" \
    --parameter-filters "Key=Name,Option=Equals,Values=$PARAMETER_PREFIX/oauth-client-id,$PARAMETER_PREFIX/oauth-client-secret,$TOKEN_KEY_NAME,$PARAMETER_PREFIX/pagespeed-api-key,$PARAMETER_PREFIX/service-account-json" \
    --query 'Parameters[].[Name,Type,Tier,Version]' --output text | sort
}
# present or missing, from the parameter list (never its value).
token_key_state() {
  if live_parameters | awk -v n="$TOKEN_KEY_NAME" '$1 == n { found = 1 } END { exit !found }'; then echo present; else echo missing; fi
}
policy_document() {
  aws iam get-role-policy --role-name "$1" --policy-name "$2" --query PolicyDocument --output json 2>/dev/null || echo null
}
live_state() {
  local parameters execution
  parameters="$(live_parameters | awk 'NF { printf "%s:%s:%s:v%s ", $1, $2, $3, $4 }')"
  execution="$(policy_document "$EXECUTION_ROLE_NAME" "$EXECUTION_POLICY_NAME" | jq -c 'if . == null then "missing" else [.Statement[] | (.Action | if type == "array" then .[] else . end)] | sort end')"
  echo "parameters=[${parameters% }] execution_policy=$execution"
}

echo "SEO_GOOGLE_LIVE_BEFORE $(live_state)"
plan before
CLASSIFICATION="$(classify "$WORK_DIR/before.json")"
echo "$CLASSIFICATION"
echo "SEO_GOOGLE_PLAN_VERIFIED=true"
echo "STATE_SERIAL_BEFORE=$(jq -r '.serial' "$WORK_DIR/state.json")"
echo "SEO_GOOGLE_SECRETS_INFRA_ACTION=$ACTION"
echo "PLAN_SHA256=$(sha256sum "$WORK_DIR/before.tfplan" | cut -d' ' -f1)"
TOKEN_KEY_BEFORE="$(token_key_state)"
echo "SEO_GOOGLE_TOKEN_KEY_BEFORE=$TOKEN_KEY_BEFORE"

if grep -qx 'SEO_GOOGLE_PLAN=NO_CHANGES' <<<"$CLASSIFICATION" && [[ "$TOKEN_KEY_BEFORE" == present ]]; then
  echo "SEO_GOOGLE_SECRETS_ALREADY_APPLIED=true"
  exit 0
fi
if [[ "$ACTION" == "plan" ]]; then
  echo "SEO_GOOGLE_SECRETS_INFRA_PLAN_ONLY_NO_APPLY"
  exit 0
fi

[[ "$(bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1 | cut -f1)" == "$SEO_GOOGLE_SECRETS_INFRA_EXPECTED_SHA" ]] || {
  echo "Branch moved after the SEO Google secrets run started; refusing stale execution." >&2
  exit 1
}

if grep -qx 'SEO_GOOGLE_PLAN=CHANGES' <<<"$CLASSIFICATION"; then
  [[ "$(aws s3api get-bucket-versioning --bucket "$STATE_BUCKET" --query Status --output text)" == Enabled ]]
  STATE_BACKUP_VERSION="$(jq -r '.VersionId // empty' "$WORK_DIR/object.json")"
  [[ -n "$STATE_BACKUP_VERSION" ]]
  echo "STATE_BACKUP_VERSION=$STATE_BACKUP_VERSION"

  # Apply exactly the plan that was classified.
  terraform -chdir="$APP_DIR" apply -input=false -no-color -lock-timeout=60s "$WORK_DIR/before.tfplan" > "$WORK_DIR/apply.log"

  plan after
  classify "$WORK_DIR/after.json" | grep -qx 'SEO_GOOGLE_PLAN=NO_CHANGES' || { echo "SEO Google secrets resources still differ after the apply." >&2; exit 1; }
fi

# The token key, created once inside AWS. The value goes from openssl straight into a private file (umask 077, inside
# WORK_DIR, removed right after and by the EXIT trap) and from there to AWS (file://): it is never in a variable, on a
# command line, in the output or in the Terraform state. Without the overwrite flag AWS refuses if it already exists.
if [[ "$(token_key_state)" == missing ]]; then
  TOKEN_KEY_FILE="$WORK_DIR/token-key.value"
  openssl rand -base64 48 | tr -d '\n' > "$TOKEN_KEY_FILE"
  [[ "$(( $(wc -c < "$TOKEN_KEY_FILE") ))" -ge 48 ]] || { echo "Could not make a token key of at least 48 characters." >&2; exit 1; }
  aws ssm put-parameter --region "$AWS_REGION" --name "$TOKEN_KEY_NAME" --type SecureString --tier Standard \
    --description "Seals the Sea N Shore SEO connected Google account refresh token (web task and outbox worker). Made inside AWS by seo-google-secrets-infra; never set by hand." \
    --tags "Key=Project,Value=Sea N Shore" "Key=Environment,Value=staging" "Key=ManagedBy,Value=seo-google-secrets-infra" \
    --value "file://$TOKEN_KEY_FILE" --query Version --output text > /dev/null
  rm -f -- "$TOKEN_KEY_FILE"
  echo "SEO_GOOGLE_TOKEN_KEY_CREATED=true"
else
  echo "SEO_GOOGLE_TOKEN_KEY_CREATED=false"
fi

# Live evidence, names and permissions only.
[[ "$(live_parameters | awk '$2 == "SecureString" && $3 == "Standard" { n++ } END { print n + 0 }')" == 5 ]] || {
  echo "The five SEO Google parameters are not all standard-tier SecureStrings." >&2
  exit 1
}
echo "SEO_GOOGLE_PARAMETERS_VERIFIED=true"
policy_document "$EXECUTION_ROLE_NAME" "$EXECUTION_POLICY_NAME" | jq -e --arg p "$PARAMETER_ARN_PREFIX" '
  (.Statement | length) == 1
  and ([.Statement[0].Action] | flatten) == ["ssm:GetParameters"]
  and ([.Statement[0].Resource] | flatten | sort) == ([$p + "/oauth-client-id", $p + "/oauth-client-secret", $p + "/token-key", $p + "/pagespeed-api-key", $p + "/service-account-json"] | sort)' >/dev/null || {
  echo "The live ECS execution role policy is not exactly ssm:GetParameters on the five parameters." >&2
  exit 1
}
echo "ECS_EXECUTION_SEO_GOOGLE_POLICY_VERIFIED=true"
echo "SEO_GOOGLE_LIVE_AFTER $(live_state)"
[[ "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 30 "${PUBLIC_SITE_URL%/}/api/health/live")" == 200 ]]
echo "PUBLIC_SITE_LIVE_VERIFIED=true"
echo "SEO_GOOGLE_SECRETS_INFRA_APPLY_VERIFIED=true"
