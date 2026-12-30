#!/usr/bin/env bash
# Round 13 guarded infrastructure: keep at least two web tasks, scale on memory as well as CPU,
# and alert the owner (SNS email) on web memory, running task count, ALB 5xx / connection errors,
# ephemeral storage and OOM task stops. Round DB (cost): the running task count is now the ALB's healthy targets and
# the ephemeral storage alarm is gone with Container Insights (scripts/aws/cost-trim-infra.sh). Targeted plan; only creates and in-place updates of these
# resources are accepted. The action file holds "plan" or "apply-once".
# Round H (H1): adds the operations inbox subscription (Round P3: info@beaufortmarine.in), the app 5xx rate, web CPU, the
# per-area server error alarms (SeaNShore/App ServerErrors) and the site health alarms (SiteUp).
# Round P3: max 8 tasks, scaling on requests per task (target tracking plus one-minute burst steps
# for requests and CPU), web CPU above 70% for 10 minutes, p95 latency and Lambda throttle alarms,
# and the MediaConvert monthly budget (about ₹1,000).
set -euo pipefail
umask 077
export PATH="$HOME/bin:$PATH"
export AWS_PAGER=""

EXPECTED_ACCOUNT="310356785722"
AWS_REGION="${AWS_REGION:-ap-south-1}"
STATE_BUCKET="sea-n-shore-310356785722-ap-south-1-tfstate"
STATE_KEY="sea-n-shore/staging/terraform.tfstate"
APP_DIR="$PWD/infra/aws/app"
ACTION_FILE="scripts/aws/web-resilience-infra-action.txt"
CLUSTER="sea-n-shore-staging"
SERVICE="sea-n-shore-staging-web"
PUBLIC_SITE_URL="$(tr -d '[:space:]' < scripts/aws/public-site-url.txt)"
[[ "$PUBLIC_SITE_URL" =~ ^https://[a-z0-9.-]+$ ]]
export PUBLIC_SITE_URL

[[ "${WEB_RESILIENCE_INFRA_EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || {
  echo "WEB_RESILIENCE_INFRA_EXPECTED_SHA must be an exact commit SHA." >&2
  exit 1
}
[[ "$(git rev-parse HEAD)" == "$WEB_RESILIENCE_INFRA_EXPECTED_SHA" ]]
[[ "$(git remote get-url origin)" == "https://github.com/adityaps70/SEA-N-SHORE-CODEX.git" ]]
git diff --quiet HEAD -- \
  infra/aws/app/main.tf \
  infra/aws/app/web-resilience.tf \
  scripts/aws/web-resilience-infra.sh \
  scripts/aws/web-resilience-infra-action.txt \
  scripts/aws/web-resilience-infra.test.mjs \
  scripts/aws/public-site-url.txt \
  .github/workflows/aws-web-resilience-infra.yml
[[ "$(aws sts get-caller-identity --query Account --output text)" == "$EXPECTED_ACCOUNT" ]]
source scripts/aws/bootstrap-terraform-lock.sh

ACTION="$(cut -d' ' -f1 < "$ACTION_FILE" | tr -d '[:space:]')"
case "$ACTION" in plan|apply-once|resubscribe-once) ;; *) echo "Unsupported web resilience infrastructure action." >&2; exit 1 ;; esac

# Owner (15 Nov): send info@beaufortmarine.in a fresh confirmation for the alerts topic (the 12 Nov link has expired).
# Only while that address is not confirmed; it changes nothing else (no Terraform, no other subscription). The same
# email endpoint, so a later Terraform plan sees the subscription it already manages.
OPERATIONS_INBOX="info@beaufortmarine.in"
ALERTS_TOPIC_ARN="arn:aws:sns:$AWS_REGION:$EXPECTED_ACCOUNT:sea-n-shore-staging-alerts"
alert_subscription_status() {
  aws sns list-subscriptions-by-topic --region "$AWS_REGION" --topic-arn "$ALERTS_TOPIC_ARN" --output json |
    jq -r --arg inbox "$OPERATIONS_INBOX" '[.Subscriptions[] | select(.Protocol == "email" and .Endpoint == $inbox) | if (.SubscriptionArn | startswith("arn:")) then "confirmed" else .SubscriptionArn end] | first // "absent"'
}
if [[ "$ACTION" == "resubscribe-once" ]]; then
  [[ "$(bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1 | cut -f1)" == "$WEB_RESILIENCE_INFRA_EXPECTED_SHA" ]]
  BEFORE="$(alert_subscription_status)"
  echo "OPERATIONS_ALERT_SUBSCRIPTION_BEFORE=$BEFORE"
  if [[ "$BEFORE" == "confirmed" ]]; then
    echo "OPERATIONS_ALERT_CONFIRMATION_NOT_NEEDED=true"
  else
    SENT="$(aws sns subscribe --region "$AWS_REGION" --topic-arn "$ALERTS_TOPIC_ARN" --protocol email \
      --notification-endpoint "$OPERATIONS_INBOX" --query SubscriptionArn --output text)"
    [[ "$SENT" == "pending confirmation" ]] || { echo "Unexpected subscribe answer (not pending)." >&2; exit 1; }
    echo "OPERATIONS_ALERT_CONFIRMATION_SENT=true at=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  fi
  echo "OPERATIONS_ALERT_SUBSCRIPTION_AFTER=$(alert_subscription_status)"
  echo "WEB_RESILIENCE_RESUBSCRIBE_VERIFIED=true"
  exit 0
fi

WORK_DIR="$(mktemp -d "$PWD/.web-resilience-infra.XXXXXXXX")"
trap 'rm -rf -- "$WORK_DIR"' EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM

aws s3api get-object --bucket "$STATE_BUCKET" --key "$STATE_KEY" --region "$AWS_REGION" \
  "$WORK_DIR/state.json" > "$WORK_DIR/object.json"
jq -e '.lineage == "197a6fae-9997-636e-e52b-c3ac6da85d90"' "$WORK_DIR/state.json" >/dev/null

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

echo "== Live web service before =="
aws ecs describe-services --region "$AWS_REGION" --cluster "$CLUSTER" --services "$SERVICE" --output json \
  | jq -r '.services[0] | "WEB_BEFORE desired=\(.desiredCount) running=\(.runningCount) taskDefinition=\(.taskDefinition | split("/") | last)"'
aws application-autoscaling describe-scalable-targets --region "$AWS_REGION" --service-namespace ecs \
  --resource-ids "service/$CLUSTER/$SERVICE" --output json \
  | jq -r '.ScalableTargets[] | "SCALING_BEFORE min=\(.MinCapacity) max=\(.MaxCapacity)"'

terraform -chdir="$APP_DIR" init -input=false -no-color \
  -backend-config="bucket=$STATE_BUCKET" \
  -backend-config="key=$STATE_KEY" \
  -backend-config="region=$AWS_REGION" \
  -backend-config=use_lockfile=true > "$WORK_DIR/init.log"

TARGETS=(
  aws_appautoscaling_target.web
  aws_appautoscaling_policy.cpu
  aws_appautoscaling_policy.memory
  aws_sns_topic.alerts
  aws_sns_topic_subscription.alerts_email
  aws_sns_topic_policy.alerts
  aws_cloudwatch_metric_alarm.web_memory_high
  aws_cloudwatch_metric_alarm.web_running_tasks_low
  aws_cloudwatch_metric_alarm.alb_gateway_errors
  aws_cloudwatch_metric_alarm.alb_target_connection_errors
  aws_cloudwatch_event_rule.ecs_out_of_memory
  aws_cloudwatch_event_target.ecs_out_of_memory
  aws_sns_topic_subscription.alerts_operations_email
  aws_cloudwatch_metric_alarm.alb_target_5xx_rate
  aws_cloudwatch_metric_alarm.web_cpu_high
  aws_cloudwatch_metric_alarm.api_server_errors
  aws_cloudwatch_metric_alarm.site_health
  aws_appautoscaling_policy.requests
  aws_appautoscaling_policy.requests_burst
  aws_cloudwatch_metric_alarm.web_requests_burst
  aws_appautoscaling_policy.cpu_burst
  aws_cloudwatch_metric_alarm.web_cpu_burst
  aws_cloudwatch_metric_alarm.web_latency_p95
  aws_cloudwatch_metric_alarm.lambda_throttles
  aws_budgets_budget.mediaconvert
)
PLAN_ARGS=()
for target in "${TARGETS[@]}"; do PLAN_ARGS+=("-target=$target"); done

terraform -chdir="$APP_DIR" plan -input=false -no-color -lock-timeout=60s \
  "${PLAN_ARGS[@]}" -var-file="$WORK_DIR/variables.json" -out="$WORK_DIR/resilience.tfplan" > "$WORK_DIR/plan.log"
terraform -chdir="$APP_DIR" show -json "$WORK_DIR/resilience.tfplan" > "$WORK_DIR/plan.json"

python3 - "$WORK_DIR/plan.json" <<'PY'
import json, sys
allowed = {
  'aws_appautoscaling_target.web': {('update',)},
  'aws_appautoscaling_policy.cpu': {('update',)},
  'aws_appautoscaling_policy.memory': {('create',)},
  'aws_sns_topic.alerts': {('create',)},
  'aws_sns_topic_subscription.alerts_email': {('create',)},
  'aws_sns_topic_policy.alerts': {('create',)},
  'aws_cloudwatch_metric_alarm.web_memory_high': {('create',)},
  # Round DB (cost): the alarm moves to the ALB's HealthyHostCount (scripts/aws/cost-trim-infra.sh applies it); see
  # the bounded update check below.
  'aws_cloudwatch_metric_alarm.web_running_tasks_low': {('create',), ('update',)},
  'aws_cloudwatch_metric_alarm.alb_gateway_errors': {('create',)},
  'aws_cloudwatch_metric_alarm.alb_target_connection_errors': {('create',)},
  'aws_cloudwatch_event_rule.ecs_out_of_memory': {('create',)},
  'aws_cloudwatch_event_target.ecs_out_of_memory': {('create',)},
  # Round H (H1)
  # Round P3: the operations inbox moves to info@beaufortmarine.in; an email endpoint change replaces the subscription.
  'aws_sns_topic_subscription.alerts_operations_email': {('create',), ('delete', 'create'), ('create', 'delete')},
  'aws_cloudwatch_metric_alarm.alb_target_5xx_rate': {('create',)},
  # Round P3: CPU above 70% for 10 minutes (was 80% for 15); see the bounded update check below.
  'aws_cloudwatch_metric_alarm.web_cpu_high': {('create',), ('update',)},
  'aws_appautoscaling_policy.requests': {('create',)},
  'aws_appautoscaling_policy.requests_burst': {('create',)},
  'aws_cloudwatch_metric_alarm.web_requests_burst': {('create',)},
  'aws_appautoscaling_policy.cpu_burst': {('create',)},
  'aws_cloudwatch_metric_alarm.web_cpu_burst': {('create',)},
  'aws_cloudwatch_metric_alarm.web_latency_p95': {('create',)},
  'aws_cloudwatch_metric_alarm.lambda_throttles': {('create',)},
  'aws_budgets_budget.mediaconvert': {('create',), ('update',)},
}
# Round H (H1): one alarm per key API area and per site check, each only created.
allowed_instances = {
  'aws_cloudwatch_metric_alarm.api_server_errors': {'feed', 'impressions', 'messaging', 'jobs', 'learning', 'payments-webhooks'},
  'aws_cloudwatch_metric_alarm.site_health': {'home', 'api-health'},
}
plan = json.load(open(sys.argv[1]))
changes = [r for r in plan.get('resource_changes', []) if r.get('mode') != 'data' and r['change']['actions'] != ['no-op']]
for r in changes:
    actions = tuple(r['change']['actions'])
    base = r['address'].split('[', 1)[0]
    if base in allowed_instances:
        # Round H: the site checks may switch to notBreaching in place (missing probe data never pages), nothing else.
        if base == 'aws_cloudwatch_metric_alarm.site_health' and r.get('index') in allowed_instances[base] and actions == ('update',):
            before, after = r['change']['before'] or {}, r['change']['after'] or {}
            changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k) and k not in ('tags', 'tags_all'))
            if changed != ['treat_missing_data'] or after.get('treat_missing_data') != 'notBreaching':
                raise SystemExit(f"site health alarm change outside treat_missing_data refused: {r['address']} {','.join(changed)}")
            continue
        if r.get('index') not in allowed_instances[base] or actions != ('create',):
            raise SystemExit(f"unexpected web resilience change refused: {r['address']} {list(actions)}")
        continue
    if r['address'] not in allowed or actions not in allowed[r['address']]:
        raise SystemExit(f"unexpected web resilience change refused: {r['address']} {list(actions)}")
print('WEB_RESILIENCE_PLAN_CHANGES=' + str(len(changes)))
for r in changes:
    print(f"WEB_RESILIENCE_CHANGE={r['address']}|{','.join(r['change']['actions'])}")
    if r['address'] == 'aws_appautoscaling_target.web':
        before, after = r['change']['before'] or {}, r['change']['after'] or {}
        print(f"WEB_SCALING_TARGET min {before.get('min_capacity')}->{after.get('min_capacity')} max {before.get('max_capacity')}->{after.get('max_capacity')}")
        changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k) and k not in ('tags', 'tags_all'))
        if set(changed) - {'min_capacity', 'max_capacity'}:
            raise SystemExit('scaling target change outside min/max refused: ' + ','.join(changed))
        if after.get('min_capacity') != 2 or after.get('max_capacity') != 8:
            raise SystemExit('scaling target must be min 2 max 8')
    if r['address'] == 'aws_cloudwatch_metric_alarm.web_running_tasks_low' and r['change']['actions'] == ['update']:
        before, after = r['change']['before'] or {}, r['change']['after'] or {}
        changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k) and k not in ('tags', 'tags_all'))
        if set(changed) - {'namespace', 'metric_name', 'dimensions', 'alarm_description'} or (after.get('namespace'), after.get('metric_name')) != ('AWS/ApplicationELB', 'HealthyHostCount'):
            raise SystemExit('running tasks alarm change outside the move to HealthyHostCount refused: ' + ','.join(changed))
    if r['address'] == 'aws_cloudwatch_metric_alarm.web_cpu_high' and r['change']['actions'] == ['update']:
        before, after = r['change']['before'] or {}, r['change']['after'] or {}
        changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k) and k not in ('tags', 'tags_all'))
        if set(changed) - {'threshold', 'evaluation_periods', 'alarm_description'} or after.get('threshold') != 70 or after.get('evaluation_periods') != 2 or after.get('period') != 300:
            raise SystemExit('web CPU alarm change outside 70% for 10 minutes refused: ' + ','.join(changed))
    if r['address'] == 'aws_sns_topic_subscription.alerts_operations_email' and r['change']['actions'] != ['create']:
        before, after = r['change']['before'] or {}, r['change']['after'] or {}
        if (before.get('endpoint'), after.get('endpoint'), after.get('protocol')) != ('operations@beaufortmarine.in', 'info@beaufortmarine.in', 'email') or before.get('topic_arn') != after.get('topic_arn'):
            raise SystemExit('operations alert subscription may only move from operations@ to info@beaufortmarine.in')
    if r['address'] == 'aws_budgets_budget.mediaconvert' and r['change']['actions'] == ['update']:
        before, after = r['change']['before'] or {}, r['change']['after'] or {}
        changed = sorted(k for k in set(before) | set(after) if before.get(k) != after.get(k) and k not in ('tags', 'tags_all'))
        # Dec 2026 (iPhone videos in the feed): the limit may also move to US$24.00 (checked below).
        if not changed or set(changed) - {'notification', 'limit_amount'} or any(sorted(n.get('subscriber_email_addresses') or []) != ['hunupunu@gmail.com', 'info@beaufortmarine.in'] for n in after.get('notification') or []):
            raise SystemExit('MediaConvert budget update may only move its emails to info@beaufortmarine.in')
    if r['address'] == 'aws_budgets_budget.mediaconvert':
        after = r['change']['after'] or {}
        filters = after.get('cost_filter') or []
        if float(after.get('limit_amount') or 0) != 24.0 or (after.get('limit_unit'), after.get('time_unit'), after.get('budget_type')) != ('USD', 'MONTHLY', 'COST'):
            raise SystemExit('MediaConvert budget must be US$24.00 a month')
        if [(f.get('name'), f.get('values')) for f in filters] != [('Service', ['AWS Elemental MediaConvert'])]:
            raise SystemExit('MediaConvert budget must filter on the MediaConvert service only')
PY

echo "STATE_SERIAL_BEFORE=$(jq -r '.serial' "$WORK_DIR/state.json")"
echo "WEB_RESILIENCE_ACTION=$ACTION"
echo "WEB_RESILIENCE_PLAN_VERIFIED=true"
echo "PLAN_SHA256=$(sha256sum "$WORK_DIR/resilience.tfplan" | cut -d' ' -f1)"

if [[ "$ACTION" == "plan" ]]; then
  echo "OPERATIONS_ALERT_SUBSCRIPTION=$(alert_subscription_status)"
  echo "WEB_RESILIENCE_PLAN_ONLY_NO_APPLY"
  exit 0
fi

[[ "$(bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1 | cut -f1)" == "$WEB_RESILIENCE_INFRA_EXPECTED_SHA" ]]
[[ "$(aws s3api get-bucket-versioning --bucket "$STATE_BUCKET" --query Status --output text)" == Enabled ]]
STATE_BACKUP_VERSION="$(jq -r '.VersionId // empty' "$WORK_DIR/object.json")"
[[ -n "$STATE_BACKUP_VERSION" ]]
echo "STATE_BACKUP_VERSION=$STATE_BACKUP_VERSION"

terraform -chdir="$APP_DIR" apply -input=false -no-color "$WORK_DIR/resilience.tfplan" > "$WORK_DIR/apply.log"

terraform -chdir="$APP_DIR" plan -input=false -no-color -lock-timeout=60s \
  "${PLAN_ARGS[@]}" -var-file="$WORK_DIR/variables.json" -out="$WORK_DIR/after.tfplan" > "$WORK_DIR/plan-after.log"
terraform -chdir="$APP_DIR" show -json "$WORK_DIR/after.tfplan" > "$WORK_DIR/plan-after.json"
[[ "$(jq '[.resource_changes[]? | select(.mode != "data") | select(.change.actions != ["no-op"])] | length' "$WORK_DIR/plan-after.json")" == "0" ]] || {
  echo "Web resilience resources still drift after apply." >&2
  exit 1
}

aws application-autoscaling describe-scalable-targets --region "$AWS_REGION" --service-namespace ecs \
  --resource-ids "service/$CLUSTER/$SERVICE" --output json > "$WORK_DIR/target.json"
jq -e '.ScalableTargets[0].MinCapacity == 2 and .ScalableTargets[0].MaxCapacity == 8' "$WORK_DIR/target.json" >/dev/null
aws application-autoscaling describe-scaling-policies --region "$AWS_REGION" --service-namespace ecs \
  --resource-id "service/$CLUSTER/$SERVICE" --output json > "$WORK_DIR/policies.json"
jq -e '[.ScalingPolicies[].TargetTrackingScalingPolicyConfiguration.PredefinedMetricSpecification.PredefinedMetricType] | (index("ECSServiceAverageCPUUtilization") != null) and (index("ECSServiceAverageMemoryUtilization") != null) and (index("ALBRequestCountPerTarget") != null)' "$WORK_DIR/policies.json" >/dev/null
jq -e '[.ScalingPolicies[] | select(.PolicyType == "StepScaling") | .PolicyName] | sort == ["sea-n-shore-staging-cpu-burst", "sea-n-shore-staging-requests-burst"]' "$WORK_DIR/policies.json" >/dev/null
echo "WEB_SCALING_VERIFIED min=2 max=8 policies=cpu,memory,requests steps=requests-burst,cpu-burst"

TOPIC_ARN="arn:aws:sns:$AWS_REGION:$EXPECTED_ACCOUNT:sea-n-shore-staging-alerts"
aws sns list-subscriptions-by-topic --region "$AWS_REGION" --topic-arn "$TOPIC_ARN" --output json > "$WORK_DIR/subscriptions.json"
jq -r '.Subscriptions[] | "ALERT_SUBSCRIPTION protocol=\(.Protocol) status=\(if (.SubscriptionArn | startswith("arn:")) then "confirmed" else .SubscriptionArn end)"' "$WORK_DIR/subscriptions.json"
# Round P3: the operations inbox is info@beaufortmarine.in (it must confirm the subscription once); operations@ is gone.
jq -e '([.Subscriptions[].Endpoint] | index("info@beaufortmarine.in") != null) and ([.Subscriptions[].Endpoint] | index("operations@beaufortmarine.in") == null)' "$WORK_DIR/subscriptions.json" >/dev/null
echo "OPERATIONS_ALERT_INBOX_VERIFIED=info@beaufortmarine.in"
aws cloudwatch describe-alarms --region "$AWS_REGION" --alarm-name-prefix sea-n-shore-staging- --output json > "$WORK_DIR/alarms.json"
for alarm in web-memory-high web-running-tasks-low alb-502-503-504 alb-target-connection-errors \
  alb-target-5xx-rate web-cpu-high web-latency-p95 lambda-throttles \
  api-feed-server-errors api-impressions-server-errors api-messaging-server-errors api-jobs-server-errors \
  api-learning-server-errors api-payments-webhooks-server-errors site-home-down site-api-health-down; do
  jq -e --arg name "sea-n-shore-staging-$alarm" --arg topic "$TOPIC_ARN" \
    '[.MetricAlarms[] | select(.AlarmName == $name) | select(.AlarmActions | index($topic))] | length == 1' "$WORK_DIR/alarms.json" >/dev/null
  echo "ALARM_VERIFIED=sea-n-shore-staging-$alarm state=$(jq -r --arg name "sea-n-shore-staging-$alarm" '.MetricAlarms[] | select(.AlarmName == $name) | .StateValue' "$WORK_DIR/alarms.json")"
done
# Round H: the site checks page only on a failed check, never on missing probe data.
for alarm in site-home-down site-api-health-down; do
  jq -e --arg name "sea-n-shore-staging-$alarm" \
    '[.MetricAlarms[] | select(.AlarmName == $name) | select(.TreatMissingData == "notBreaching")] | length == 1' "$WORK_DIR/alarms.json" >/dev/null
  echo "SITE_HEALTH_MISSING_DATA_VERIFIED=sea-n-shore-staging-$alarm notBreaching"
done
aws events list-targets-by-rule --region "$AWS_REGION" --rule sea-n-shore-staging-ecs-out-of-memory --output json \
  | jq -e --arg topic "$TOPIC_ARN" '[.Targets[] | select(.Arn == $topic)] | length == 1' >/dev/null
echo "OOM_EVENT_RULE_VERIFIED=true"
# Round P3: CPU pages at 70% for 10 minutes; the burst alarms drive the step policies, not email.
jq -e '[.MetricAlarms[] | select(.AlarmName == "sea-n-shore-staging-web-cpu-high") | select(.Threshold == 70 and .EvaluationPeriods == 2 and .Period == 300)] | length == 1' "$WORK_DIR/alarms.json" >/dev/null
for alarm in web-requests-burst web-cpu-burst; do
  jq -e --arg name "sea-n-shore-staging-$alarm" '[.MetricAlarms[] | select(.AlarmName == $name) | select(.Period == 60) | select(.AlarmActions | length == 1 and (.[0] | contains(":scalingPolicy:")))] | length == 1' "$WORK_DIR/alarms.json" >/dev/null
  echo "BURST_ALARM_VERIFIED=sea-n-shore-staging-$alarm"
done
aws budgets describe-budget --account-id "$EXPECTED_ACCOUNT" --budget-name sea-n-shore-staging-mediaconvert-monthly --output json \
  | jq -e '.Budget | (.BudgetLimit.Amount | tonumber) == 24 and .BudgetLimit.Unit == "USD" and .TimeUnit == "MONTHLY" and .CostFilters.Service == ["AWS Elemental MediaConvert"]' >/dev/null
echo "MEDIACONVERT_BUDGET_VERIFIED limit=USD24.00/month"

# Autoscaling min 2 raises the service if it was below; wait until two tasks are running.
SETTLED=false
for attempt in $(seq 1 60); do
  STATE="$(aws ecs describe-services --region "$AWS_REGION" --cluster "$CLUSTER" --services "$SERVICE" --output json)"
  if jq -e '.services[0].desiredCount >= 2 and .services[0].runningCount >= 2' <<<"$STATE" >/dev/null; then
    SETTLED=true
    break
  fi
  sleep 10
done
jq -r '.services[0] | "WEB_AFTER desired=\(.desiredCount) running=\(.runningCount) taskDefinition=\(.taskDefinition | split("/") | last)"' <<<"$STATE"
[[ "$SETTLED" == true ]]
echo "WEB_RESILIENCE_APPLY_VERIFIED=true"
