#!/usr/bin/env bash
# Mobile app (owner 14 Dec; approved at about $1 a month for the new WAF rule): the minimum edge setup for the Android
# test build.
# - A Cognito "mobile" app client: no secret, password, SRP and (Sign in with Apple, applied 22 Dec)
#   custom-auth sign-in, refresh token rotation (60-second grace,
#   3650 days), Google sign-in back to the app's scheme, or the staff
#   preview APK's (net.seanshore.app.preview), only. The deploy passes its id as AWS_COGNITO_MOBILE_CLIENT_ID
#   (a follow-up PR, with the id this runner prints).
# - CloudFront /api/mobile/*: the Authorization header reaches the origin (mobile_api cache policy).
# - WAF: PerBearerRateLimit (1,000 requests per 5 minutes per token), PerIpRateLimit skips bearer requests, and the
#   body-XSS block skips a JSON POST with a bearer token to the app's exact text routes.
# Targeted plan, classified by scripts/aws/check-mobile-edge-plan.py; anything else is refused. The action file holds
# "plan" or "apply-once <sha>".
set -euo pipefail
umask 077
export PATH="$HOME/bin:$PATH"
export AWS_PAGER=""

EXPECTED_ACCOUNT="310356785722"
AWS_REGION="${AWS_REGION:-ap-south-1}"
STATE_BUCKET="sea-n-shore-310356785722-ap-south-1-tfstate"
STATE_KEY="sea-n-shore/staging/terraform.tfstate"
APP_DIR="$PWD/infra/aws/app"
ACTION_FILE="scripts/aws/mobile-edge-infra-action.txt"
WAF_NAME="sea-n-shore-staging-edge"
WAF_ID="3d249028-c2ca-4c2e-bcc4-1ef31ad2acc0"
CLIENT_NAME="sea-n-shore-staging-mobile"
POLICY_NAME="sea-n-shore-staging-mobile-api"
PUBLIC_SITE_URL="$(tr -d '[:space:]' < scripts/aws/public-site-url.txt)"
[[ "$PUBLIC_SITE_URL" =~ ^https://[a-z0-9.-]+$ ]]
export PUBLIC_SITE_URL

[[ "${MOBILE_EDGE_INFRA_EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || {
  echo "MOBILE_EDGE_INFRA_EXPECTED_SHA must be an exact commit SHA." >&2
  exit 1
}
[[ "$(git rev-parse HEAD)" == "$MOBILE_EDGE_INFRA_EXPECTED_SHA" ]]
[[ "$(git remote get-url origin)" == "https://github.com/adityaps70/SEA-N-SHORE-CODEX.git" ]]
git diff --quiet HEAD -- \
  infra/aws/app/auth.tf \
  infra/aws/app/edge.tf \
  infra/aws/app/main.tf \
  scripts/aws/mobile-edge-infra.sh \
  scripts/aws/mobile-edge-infra-action.txt \
  scripts/aws/mobile-edge-infra.test.mjs \
  scripts/aws/check-mobile-edge-plan.py \
  scripts/aws/public-site-url.txt \
  .github/workflows/aws-mobile-edge-infra.yml
[[ "$(aws sts get-caller-identity --query Account --output text)" == "$EXPECTED_ACCOUNT" ]]
source scripts/aws/bootstrap-terraform-lock.sh

ACTION="$(cut -d' ' -f1 < "$ACTION_FILE" | tr -d '[:space:]')"
case "$ACTION" in plan|apply-once) ;; *) echo "Unsupported mobile edge infrastructure action." >&2; exit 1 ;; esac

WORK_DIR="$(mktemp -d "$PWD/.mobile-edge-infra.XXXXXXXX")"
TF_TMPDIR="$(mktemp -d /var/tmp/sns-tf.XXXXXX)"
export TMPDIR="$TF_TMPDIR"
trap 'rm -rf -- "$WORK_DIR" "$TF_TMPDIR"' EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM

aws s3api get-object --bucket "$STATE_BUCKET" --key "$STATE_KEY" --region "$AWS_REGION" \
  "$WORK_DIR/state.json" > "$WORK_DIR/object.json"
jq -e '.lineage == "197a6fae-9997-636e-e52b-c3ac6da85d90"' "$WORK_DIR/state.json" >/dev/null
jq -e --arg id "$WAF_ID" '[.resources[] | select(.mode == "managed" and .type == "aws_wafv2_web_acl" and .name == "edge") | .instances[].attributes.id] == [$id]' "$WORK_DIR/state.json" >/dev/null

python3 - "$WORK_DIR/state.json" "$WORK_DIR/variables.json" <<'PY'
import json, os, sys
state_path, output_path = sys.argv[1:]
resources = json.load(open(state_path))['resources']
def attrs(kind, name):
    matches = [r for r in resources if r.get('mode') == 'managed' and r.get('type') == kind and r.get('name') == name]
    assert len(matches) == 1 and len(matches[0].get('instances') or []) == 1, f'{kind}.{name}'
    return matches[0]['instances'][0]['attributes']
web = attrs('aws_ecs_task_definition', 'web')
image = next(c for c in json.loads(web['container_definitions']) if c['name'] == 'web')['image']
json.dump({
    'image_tag': image.rsplit(':', 1)[1],
    'site_url': os.environ['PUBLIC_SITE_URL'],
    'aurora_engine_version': attrs('aws_rds_cluster', 'aurora')['engine_version'],
}, open(output_path, 'w'))
PY

USER_POOL_ID="$(jq -r '[.resources[] | select(.mode=="managed" and .type=="aws_cognito_user_pool" and .name=="app") | .instances[0].attributes.id][0] // empty' "$WORK_DIR/state.json")"
CF_ID="$(jq -r '[.resources[] | select(.mode=="managed" and .type=="aws_cloudfront_distribution" and .name=="app") | .instances[].attributes.id] | if length == 1 then .[0] else error("Expected exactly one app distribution in state") end' "$WORK_DIR/state.json")"
[[ "$USER_POOL_ID" =~ ^ap-south-1_[A-Za-z0-9]+$ ]]
[[ "$CF_ID" =~ ^E[A-Z0-9]+$ ]]

# Rule names and the capacity only; never a header value.
waf_summary() {
  jq -r --arg prefix "$1" '
    .WebACL as $w
    | "\($prefix)_RULES=" + ([$w.Rules[] | "\(.Priority):\(.Name)"] | join(",")),
      "\($prefix)_CAPACITY=" + ($w.Capacity | tostring)
  '
}
echo "== Before =="
aws wafv2 get-web-acl --scope CLOUDFRONT --region us-east-1 --name "$WAF_NAME" --id "$WAF_ID" --output json \
  | waf_summary WAF_BEFORE
echo "MOBILE_CLIENTS_BEFORE=$(aws cognito-idp list-user-pool-clients --region "$AWS_REGION" --user-pool-id "$USER_POOL_ID" --max-results 60 --output json \
  | jq --arg name "$CLIENT_NAME" '[.UserPoolClients[] | select(.ClientName == $name)] | length')"

terraform -chdir="$APP_DIR" init -input=false -no-color \
  -backend-config="bucket=$STATE_BUCKET" \
  -backend-config="key=$STATE_KEY" \
  -backend-config="region=$AWS_REGION" \
  -backend-config=use_lockfile=true > "$WORK_DIR/init.log"

TARGETS=(
  aws_cognito_user_pool_client.mobile
  aws_cloudfront_cache_policy.mobile_api
  aws_cloudfront_distribution.app
  aws_wafv2_web_acl.edge
)
PLAN_ARGS=()
for target in "${TARGETS[@]}"; do PLAN_ARGS+=("-target=$target"); done

terraform_plan_bounded "$WORK_DIR/plan.log" -chdir="$APP_DIR" plan -input=false -no-color -lock-timeout=60s \
  "${PLAN_ARGS[@]}" -var-file="$WORK_DIR/variables.json" -out="$WORK_DIR/mobile-edge.tfplan"
terraform -chdir="$APP_DIR" show -json "$WORK_DIR/mobile-edge.tfplan" > "$WORK_DIR/plan.json"
python3 scripts/aws/check-mobile-edge-plan.py "$WORK_DIR/plan.json" | tee "$WORK_DIR/classify.out"

echo "STATE_SERIAL_BEFORE=$(jq -r '.serial' "$WORK_DIR/state.json")"
echo "MOBILE_EDGE_ACTION=$ACTION"
echo "MOBILE_EDGE_PLAN_VERIFIED=true"
echo "PLAN_SHA256=$(sha256sum "$WORK_DIR/mobile-edge.tfplan" | cut -d' ' -f1)"

if [[ "$ACTION" == "plan" ]]; then
  echo "MOBILE_EDGE_INFRA_PLAN_ONLY_NO_APPLY"
  exit 0
fi
if grep -qx 'MOBILE_EDGE_PLAN=NO_CHANGES' "$WORK_DIR/classify.out"; then
  echo "The mobile edge setup is already applied; nothing to apply." >&2
  exit 1
fi

[[ "$(bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1 | cut -f1)" == "$MOBILE_EDGE_INFRA_EXPECTED_SHA" ]]
[[ "$(aws s3api get-bucket-versioning --bucket "$STATE_BUCKET" --query Status --output text)" == Enabled ]]
STATE_BACKUP_VERSION="$(jq -r '.VersionId // empty' "$WORK_DIR/object.json")"
[[ -n "$STATE_BACKUP_VERSION" ]]
echo "STATE_BACKUP_VERSION=$STATE_BACKUP_VERSION"

# Apply exactly the saved plan that was just checked.
terraform -chdir="$APP_DIR" apply -input=false -no-color "$WORK_DIR/mobile-edge.tfplan" > "$WORK_DIR/apply.log"

terraform_plan_bounded "$WORK_DIR/plan-after.log" -chdir="$APP_DIR" plan -input=false -no-color -lock-timeout=60s \
  "${PLAN_ARGS[@]}" -var-file="$WORK_DIR/variables.json" -out="$WORK_DIR/after.tfplan"
terraform -chdir="$APP_DIR" show -json "$WORK_DIR/after.tfplan" > "$WORK_DIR/plan-after.json"
[[ "$(jq '[.resource_changes[]? | select(.mode != "data") | select(.change.actions != ["no-op"])] | length' "$WORK_DIR/plan-after.json")" == "0" ]] || {
  echo "The mobile edge setup still drifts after apply." >&2
  jq -c '[.resource_changes[]? | select(.mode != "data") | select(.change.actions != ["no-op"]) | {address, actions: .change.actions}]' "$WORK_DIR/plan-after.json" >&2
  exit 1
}
echo "MOBILE_EDGE_DRIFT_FREE=true"

# The live client, found by name: exactly one, with the approved settings. Its id is public (the app ships it).
aws cognito-idp list-user-pool-clients --region "$AWS_REGION" --user-pool-id "$USER_POOL_ID" --max-results 60 --output json > "$WORK_DIR/clients.json"
MOBILE_CLIENT_ID="$(jq -r --arg name "$CLIENT_NAME" '[.UserPoolClients[] | select(.ClientName == $name) | .ClientId] | if length == 1 then .[0] else error("Expected exactly one mobile client") end' "$WORK_DIR/clients.json")"
[[ "$MOBILE_CLIENT_ID" =~ ^[a-z0-9]{10,128}$ ]]
aws cognito-idp describe-user-pool-client --region "$AWS_REGION" --user-pool-id "$USER_POOL_ID" --client-id "$MOBILE_CLIENT_ID" --output json > "$WORK_DIR/client.json"
jq -e '
  .UserPoolClient
  | (has("ClientSecret") | not)
    and (.ExplicitAuthFlows | sort) == ["ALLOW_CUSTOM_AUTH", "ALLOW_USER_PASSWORD_AUTH", "ALLOW_USER_SRP_AUTH"]
    and .RefreshTokenRotation.Feature == "ENABLED"
    and .RefreshTokenRotation.RetryGracePeriodSeconds == 60
    and .RefreshTokenValidity == 3650
    and (.TokenValidityUnits.RefreshToken // "days") == "days"
    and .AccessTokenValidity == 60 and .TokenValidityUnits.AccessToken == "minutes"
    and .IdTokenValidity == 60 and .TokenValidityUnits.IdToken == "minutes"
    and .EnableTokenRevocation == true
    and .PreventUserExistenceErrors == "ENABLED"
    and (.CallbackURLs | sort) == ["net.seanshore.app.preview://auth/callback", "net.seanshore.app://auth/callback"]
    and ((.LogoutURLs // []) == [])
    and .AllowedOAuthFlows == ["code"]
    and .AllowedOAuthFlowsUserPoolClient == true
    and (.AllowedOAuthScopes | sort) == ["aws.cognito.signin.user.admin", "email", "openid", "profile"]
' "$WORK_DIR/client.json" >/dev/null || {
  echo "The live mobile client does not have the approved settings." >&2
  exit 1
}
echo "MOBILE_CLIENT_VERIFIED=true"
echo "AWS_COGNITO_MOBILE_CLIENT_ID=$MOBILE_CLIENT_ID"

# The live web ACL: PerBearerRateLimit as approved, and the capacity well inside the 1,500 WCU default.
aws wafv2 get-web-acl --scope CLOUDFRONT --region us-east-1 --name "$WAF_NAME" --id "$WAF_ID" --output json > "$WORK_DIR/waf.json"
waf_summary WAF_AFTER < "$WORK_DIR/waf.json"
jq -e '
  .WebACL
  | .Capacity < 1500
    and ([.Rules[] | select(.Name == "PerBearerRateLimit")] as $r
      | ($r | length) == 1
        and $r[0].Priority == 23
        and ($r[0].Action | keys) == ["Block"]
        and $r[0].Statement.RateBasedStatement.Limit == 1000
        and $r[0].Statement.RateBasedStatement.EvaluationWindowSec == 300
        and $r[0].Statement.RateBasedStatement.AggregateKeyType == "CUSTOM_KEYS"
        and ([$r[0].Statement.RateBasedStatement.CustomKeys[].Header.Name] == ["authorization"]))
    and ([.Rules[] | select(.Name == "PerIpRateLimit")] | length) == 1
    and ([.Rules[] | select(.Name == "PerIpCeiling")] | length) == 1
' "$WORK_DIR/waf.json" >/dev/null || {
  echo "The live web ACL does not have the approved bearer rule." >&2
  exit 1
}
echo "WAF_BEARER_RATE_LIMIT_VERIFIED=true"

# The live distribution, once deployed: /api/mobile/* last, on the mobile_api policy, which keys on Authorization.
aws cloudfront list-cache-policies --type custom --output json > "$WORK_DIR/policies.json"
POLICY_ID="$(jq -r --arg name "$POLICY_NAME" '[.CachePolicyList.Items[] | select(.CachePolicy.CachePolicyConfig.Name == $name) | .CachePolicy.Id] | if length == 1 then .[0] else error("Expected exactly one mobile API cache policy") end' "$WORK_DIR/policies.json")"
jq -e --arg id "$POLICY_ID" '
  .CachePolicyList.Items[] | select(.CachePolicy.Id == $id) | .CachePolicy.CachePolicyConfig
  | .MinTTL == 0 and .DefaultTTL == 0 and .MaxTTL == 300
    and .ParametersInCacheKeyAndForwardedToOrigin.CookiesConfig.CookieBehavior == "none"
    and .ParametersInCacheKeyAndForwardedToOrigin.HeadersConfig.HeaderBehavior == "whitelist"
    and (.ParametersInCacheKeyAndForwardedToOrigin.HeadersConfig.Headers.Items | sort) == ["Authorization", "x-sns-viewer-host"]
    and .ParametersInCacheKeyAndForwardedToOrigin.QueryStringsConfig.QueryStringBehavior == "all"
' "$WORK_DIR/policies.json" >/dev/null
echo "MOBILE_API_CACHE_POLICY_VERIFIED=true"
aws cloudfront wait distribution-deployed --id "$CF_ID"
aws cloudfront get-distribution-config --id "$CF_ID" --output json > "$WORK_DIR/distribution.json"
jq -e --arg policy "$POLICY_ID" '
  .DistributionConfig.CacheBehaviors.Items[-1]
  | .PathPattern == "/api/mobile/*"
    and .TargetOriginId == "sea-n-shore-staging-alb"
    and .ViewerProtocolPolicy == "https-only"
    and .CachePolicyId == $policy
    and .OriginRequestPolicyId == "b689b0a8-53d0-40ab-baf2-68738e2966ac"
    and .AllowedMethods.Quantity == 7
    and .FunctionAssociations.Quantity == 1
' "$WORK_DIR/distribution.json" >/dev/null || {
  echo "The live /api/mobile/* behavior is not as approved." >&2
  exit 1
}
echo "MOBILE_API_BEHAVIOR_VERIFIED=true"

# Through CloudFront and the WAF: a made-up bearer token now reaches the app, which refuses it as an invalid token
# (before this change CloudFront dropped the header and the app answered as if no token was sent). The token must be
# shaped like a JWT (three base64url parts, src/features/mobile-api/auth.ts readBearerToken): the app treats anything
# else as no token at all and answers plain "Bearer" (the 16 Dec apply's probe failed on exactly that).
PROBE_TOKEN="eyJhbGciOiJub25lIn0.e30.bm90LWEtcmVhbC10b2tlbg"
PROBE_HEADERS="$WORK_DIR/probe-headers.txt"
for attempt in 1 2 3 4 5 6; do
  code="$(curl -sS -o /dev/null -D "$PROBE_HEADERS" -w '%{http_code}' --max-time 30 -H "Authorization: Bearer $PROBE_TOKEN" "${PUBLIC_SITE_URL%/}/api/mobile/v1/me" || true)"
  if [[ "$code" == 401 ]] && grep -qi '^www-authenticate: Bearer error="invalid_token"' "$PROBE_HEADERS"; then break; fi
  [[ "$attempt" == 6 ]] && { echo "The bearer token does not reach the app through CloudFront (HTTP $code)." >&2; exit 1; }
  sleep 20
done
echo "MOBILE_BEARER_REACHES_ORIGIN=true"
[[ "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 30 "${PUBLIC_SITE_URL%/}/api/mobile/v1/config")" == 200 ]]
echo "MOBILE_CONFIG_LIVE=true"

[[ "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 30 "${PUBLIC_SITE_URL%/}/api/health/live")" == 200 ]]
echo "PUBLIC_SITE_LIVE_VERIFIED=true"
echo "MOBILE_EDGE_INFRA_APPLY_VERIFIED=true"
