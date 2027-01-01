import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { guardAction } from './guard-value.mjs'

// Realtime fan-out runner (Round ARCH broadcast fix): may only update the fan-out Lambda's code in place and remove
// the one dynamodb:Scan statement from its role policy. Nothing else in a plan is accepted.
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const script = read('./realtime-fanout-infra.sh')
const workflow = read('../../.github/workflows/aws-realtime-fanout-infra.yml')
const classifier = new URL('./check-realtime-fanout-plan.py', import.meta.url).pathname
const LAMBDA = 'aws_lambda_function.realtime_fanout'
const CONNECTION = 'aws_lambda_function.realtime_connection'
const POLICY = 'aws_iam_role_policy.realtime_fanout'
const ARCHIVE = 'data.archive_file.realtime_fanout'
const CONNECTION_ARCHIVE = 'data.archive_file.realtime_connection'
const SID = 'BroadcastFeedInvalidations'
const RULE = 'aws_cloudwatch_event_rule.realtime_events'
const ADDED = ['notification.created']
const AUTHORIZER = 'aws_lambda_function.realtime_authorizer'
const SIGN_UP = 'aws_lambda_function.cognito_pre_sign_up_link'
const EMAIL = 'aws_lambda_function.cognito_resend_email_sender'
const RESERVED = { [AUTHORIZER]: 100, [CONNECTION]: 100, [LAMBDA]: 50, [SIGN_UP]: 25, [EMAIL]: 25 }
const LAMBDAS = [LAMBDA, CONNECTION, AUTHORIZER, SIGN_UP, EMAIL]
const ROUTE = 'aws_apigatewayv2_route.realtime_default'
const ROUTE_RESPONSE = 'aws_apigatewayv2_route_response.realtime_default'
const ARCHIVES = [ARCHIVE, CONNECTION_ARCHIVE, 'data.archive_file.realtime_authorizer', 'data.archive_file.cognito_pre_sign_up_link', 'data.archive_file.cognito_resend_email_sender']

test('guarded, exact-head, plan by default, four targets, applies only the classified plan', () => {
  assert.ok(['plan', 'apply-once'].includes(guardAction(read('./realtime-fanout-infra-action.txt'))))
  assert.match(script, /REALTIME_FANOUT_INFRA_EXPECTED_SHA/)
  assert.match(script, /case "\$ACTION" in plan\|apply-once\) ;;/)
  assert.deepEqual(script.match(/-target="\$[A-Z_]+"/g), [
    '-target="$LAMBDA_ADDRESS"', '-target="$CONNECTION_LAMBDA_ADDRESS"', '-target="$AUTHORIZER_LAMBDA_ADDRESS"',
    '-target="$SIGN_UP_LAMBDA_ADDRESS"', '-target="$EMAIL_LAMBDA_ADDRESS"', '-target="$POLICY_ADDRESS"', '-target="$RULE_ADDRESS"',
    '-target="$ROUTE_ADDRESS"', '-target="$ROUTE_RESPONSE_ADDRESS"',
  ])
  assert.match(script, /^ROUTE_ADDRESS="aws_apigatewayv2_route\.realtime_default"$/m)
  assert.match(script, /^ROUTE_RESPONSE_ADDRESS="aws_apigatewayv2_route_response\.realtime_default"$/m)
  assert.match(script, /"\$RULE_ADDRESS" "\$RULE_ADDED_TYPES" "\$RESERVED" \\\n {4}"\$ROUTE_ADDRESS" "\$ROUTE_RESPONSE_ADDRESS"/)
  assert.equal(/^ARCHIVE_ADDRESSES="(.+)"$/m.exec(script)[1], ARCHIVES.join(','))
  // Phase 5: the reservations, and the account check that runs before any apply.
  assert.deepEqual(JSON.parse(/^RESERVED='(.+)'$/m.exec(script)[1]), RESERVED)
  assert.equal(Object.values(RESERVED).reduce((a, b) => a + b, 0), Number(/^RESERVED_TOTAL=(\d+)$/m.exec(script)[1]))
  assert.match(script, /^MIN_ACCOUNT_LIMIT=1000$/m)
  assert.match(script, /^MIN_UNRESERVED_AFTER=100$/m)
  assert.ok(script.indexOf('(( ACCOUNT_LIMIT >= MIN_ACCOUNT_LIMIT ))') < script.indexOf('if [[ "$ACTION" == "plan" ]]; then'))
  assert.match(script, /grep -q ' reserved=\\\[100 100 50 25 25\\\]\$' <<<"\$LIVE_AFTER"/)
  assert.match(script, /RULE_ADDRESS="aws_cloudwatch_event_rule\.realtime_events"/)
  assert.match(script, /RULE_ADDED_TYPES='\["notification\.created"\]'/)
  assert.match(script, /grep -q 'rule_types=\.\*"notification\.created"' <<<"\$LIVE_AFTER"/)
  assert.match(script, /CONNECTION_LAMBDA_ADDRESS="aws_lambda_function\.realtime_connection"/)
  assert.match(script, /LAMBDA_ADDRESS="aws_lambda_function\.realtime_fanout"/)
  assert.match(script, /POLICY_ADDRESS="aws_iam_role_policy\.realtime_fanout"/)
  assert.match(script, /REMOVED_SID="BroadcastFeedInvalidations"/)
  assert.match(script, /terraform_plan_bounded "\$WORK_DIR\/\$1\.log" -chdir="\$APP_DIR" plan /)
  assert.ok(script.indexOf('source scripts/aws/bootstrap-terraform-lock.sh') < script.indexOf('terraform -chdir'))
  const moved = script.indexOf('bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1')
  const apply = script.indexOf('terraform -chdir="$APP_DIR" apply -input=false -no-color -lock-timeout=60s "$WORK_DIR/before.tfplan"')
  assert.ok(moved > 0 && apply > moved)
  assert.ok(script.indexOf('if [[ "$ACTION" == "plan" ]]; then') < moved)
  assert.equal((script.match(/terraform -chdir="\$APP_DIR" apply/g) || []).length, 1)
  // After the apply: no difference left and the live policy has no Scan.
  assert.match(script, /grep -q ' scan_statements=0 ' <<<"\$LIVE_AFTER"/)
  assert.match(script, /REALTIME_FANOUT_APPLY_COMPLETE/)
  assert.match(workflow, /environment: staging-apply/)
  assert.match(workflow, /run: bash scripts\/aws\/arm-commit-guard\.sh/)
  assert.match(workflow, /GUARD_FILE: scripts\/aws\/realtime-fanout-infra-action\.txt/)
  assert.match(workflow, /export REALTIME_FANOUT_INFRA_EXPECTED_SHA=\{sha\}/)
  assert.match(workflow, /bash scripts\/aws\/realtime-fanout-infra\.sh/)
  assert.doesNotMatch(workflow, /social-events|SOCIAL_EVENTS/)
})

function classify(changes) {
  const dir = mkdtempSync(join(tmpdir(), 'fanout-'))
  try {
    writeFileSync(join(dir, 'plan.json'), JSON.stringify({ resource_changes: changes }))
    // The same five Lambdas and archives the runner passes (asserted against the script below).
    return spawnSync('python3', ['-I', classifier, join(dir, 'plan.json'), LAMBDAS.join(','), POLICY, ARCHIVES.join(','), SID, RULE, JSON.stringify(ADDED), JSON.stringify(RESERVED), ROUTE, ROUTE_RESPONSE], { encoding: 'utf8' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const statement = (sid, action) => ({ Sid: sid, Effect: 'Allow', Action: action, Resource: 'arn:aws:dynamodb:ap-south-1:1:table/t' })
const KEEP = [statement('ReadAndCleanRealtimeConnections', ['dynamodb:Query', 'dynamodb:DeleteItem']), statement('ConsumeRealtimeQueue', ['sqs:ReceiveMessage'])]
const policyDoc = (items) => JSON.stringify({ Version: '2012-10-17', Statement: items })
const OLD_POLICY = policyDoc([KEEP[0], statement(SID, ['dynamodb:Scan']), KEEP[1]])
const NEW_POLICY = policyDoc(KEEP)
const policy = (before, after, actions = ['update'], extra = {}) => ({
  address: POLICY,
  change: { actions, before: { name: 'p', role: 'r', policy: before }, after: { name: 'p', role: 'r', policy: after, ...extra }, after_unknown: {} },
})
const lambda = (afterChanges, actions = ['update'], afterUnknown = { last_modified: true, version: true, qualified_arn: true }, address = LAMBDA) => ({
  address,
  change: {
    actions,
    before: { function_name: 'f', memory_size: 256, timeout: 20, source_code_hash: 'old', last_modified: 'x', version: '$LATEST' },
    after: { function_name: 'f', memory_size: 256, timeout: 20, source_code_hash: 'new', ...afterChanges },
    after_unknown: afterUnknown,
  },
})
const archiveRead = { address: ARCHIVE, change: { actions: ['read'], before: null, after: {} } }
const noop = (address) => ({ address, change: { actions: ['no-op'] } })

test('accepts the code update and the Scan statement removal, and reports no change once applied', () => {
  const both = classify([archiveRead, lambda({}), policy(OLD_POLICY, NEW_POLICY)])
  assert.equal(both.status, 0, both.stderr)
  assert.match(both.stdout, /^REALTIME_FANOUT_PLAN=CODE_AND_POLICY_UPDATE$/m)
  assert.match(both.stdout, /^REALTIME_FANOUT_CODE_CHANGES=aws_lambda_function\.realtime_fanout$/m)
  assert.match(both.stdout, /^REALTIME_FANOUT_POLICY_REMOVES=BroadcastFeedInvalidations$/m)

  assert.equal(classify([lambda({})]).status, 0)
  assert.equal(classify([policy(OLD_POLICY, NEW_POLICY)]).status, 0)

  const done = classify([archiveRead, noop(LAMBDA), noop(POLICY)])
  assert.equal(done.status, 0, done.stderr)
  assert.equal(done.stdout.trim(), 'REALTIME_FANOUT_PLAN=NO_CHANGES')
})

test('nested blocks with nothing unknown are not changes (Terraform writes [{}] or [false] for them)', () => {
  // First plan run 42457216357 refused the real code update over exactly these placeholders.
  const placeholders = { last_modified: true, version: true, qualified_arn: true, architectures: [false], environment: [{}], ephemeral_storage: [{}], logging_config: [{}], tracing_config: [{}] }
  const accepted = classify([archiveRead, lambda({}, ['update'], placeholders), policy(OLD_POLICY, NEW_POLICY)])
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.match(accepted.stdout, /^REALTIME_FANOUT_PLAN=CODE_AND_POLICY_UPDATE$/m)
  // A real unknown inside a block still refuses.
  const refused = classify([lambda({}, ['update'], { ...placeholders, environment: [{ variables: true }] })])
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, /changes more than its code: \['environment'\]/)
  const refusedPolicy = classify([{ ...policy(OLD_POLICY, NEW_POLICY), change: { ...policy(OLD_POLICY, NEW_POLICY).change, after_unknown: { policy: true } } }])
  assert.notEqual(refusedPolicy.status, 0)
  assert.match(refusedPolicy.stderr, /unknown values/)
})

test("Phase 5: accepts the connection Lambda's code update too, and refuses anything else on it", () => {
  const connectionRead = { address: CONNECTION_ARCHIVE, change: { actions: ['read'], before: null, after: {} } }
  const accepted = classify([archiveRead, connectionRead, lambda({}, ['update'], undefined, CONNECTION)])
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.match(accepted.stdout, /^REALTIME_FANOUT_CODE_CHANGES=aws_lambda_function\.realtime_connection$/m)
  assert.match(accepted.stdout, /^REALTIME_FANOUT_POLICY_REMOVES=none$/m)
  const refused = classify([lambda({ memory_size: 512 }, ['update'], undefined, CONNECTION)])
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, /changes more than its code/)
  const outOfScope = classify([lambda({}, ['update'], undefined, 'aws_lambda_function.aurora_app_secret_rotation')])
  assert.notEqual(outOfScope.status, 0)
  assert.match(outOfScope.stderr, /Refusing: the plan changes/)
})

const pattern = (types, source = ['sea-n-shore.social']) => JSON.stringify({ source, 'detail-type': types })
const OLD_TYPES = ['message.created', 'feed.post_created', 'connection.accepted']
const rule = (before, after, actions = ['update'], extra = {}) => ({
  address: RULE,
  change: { actions, before: { name: 'r', tags: {}, event_pattern: before }, after: { name: 'r', tags: {}, event_pattern: after, ...extra }, after_unknown: {} },
})

test('Phase 5: accepts the realtime rule gaining exactly notification.created, nothing else', () => {
  const accepted = classify([rule(pattern(OLD_TYPES), pattern([...OLD_TYPES, 'notification.created']))])
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.match(accepted.stdout, /^REALTIME_FANOUT_RULE_ADDS=\["notification\.created"\]$/m)
  for (const [changes, reason] of [
    [[rule(pattern(OLD_TYPES), pattern([...OLD_TYPES, 'notification.created', 'user.followed']))], /adds \['notification\.created', 'user\.followed'\]/],
    [[rule(pattern(OLD_TYPES), pattern(['message.created', 'notification.created']))], /would drop/],
    [[rule(pattern(OLD_TYPES), pattern([...OLD_TYPES, 'notification.created'], ['other.source']))], /more than its detail-type list/],
    [[rule(pattern(OLD_TYPES), pattern([...OLD_TYPES, 'notification.created']), ['update'], { name: 'other' })], /other than the rule pattern/],
    [[rule(pattern(OLD_TYPES), pattern([...OLD_TYPES, 'notification.created']), ['delete', 'create'])], /not an in-place update/],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, reason)
  }
})

test('Phase 5: accepts each reservation at exactly its expected value, and nothing else', () => {
  const reserve = (address, value, extra = {}) => ({
    address,
    change: {
      actions: ['update'],
      before: { function_name: 'f', memory_size: 128, source_code_hash: 'same', reserved_concurrent_executions: -1 },
      after: { function_name: 'f', memory_size: 128, source_code_hash: 'same', reserved_concurrent_executions: value, ...extra },
      after_unknown: {},
    },
  })
  const all = classify(Object.entries(RESERVED).map(([address, value]) => reserve(address, value)))
  assert.equal(all.status, 0, all.stderr)
  assert.match(all.stdout, /^REALTIME_FANOUT_CODE_CHANGES=none$/m)
  assert.deepEqual(JSON.parse(/^REALTIME_FANOUT_RESERVED=(.+)$/m.exec(all.stdout)[1]), RESERVED)
  for (const [changes, reason] of [
    [[reserve(AUTHORIZER, 1000)], /reserved concurrency becomes 1000, expected 100/],
    [[reserve(SIGN_UP, 50)], /reserved concurrency becomes 50, expected 25/],
    [[reserve(EMAIL, 25, { memory_size: 512 })], /changes more than its code/],
    [[reserve('aws_lambda_function.aurora_app_secret_rotation', 10)], /Refusing: the plan changes/],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, reason)
  }
})

test('refuses any other Lambda change', () => {
  for (const [changes, reason] of [
    [[lambda({ memory_size: 512 })], /changes more than its code/],
    [[lambda({ timeout: 60 })], /changes more than its code/],
    [[lambda({ source_code_hash: 'old' }, ['update'], {})], /does not change its code/],
    [[lambda({}, ['delete', 'create'])], /not an in-place update/],
    [[lambda({}, ['update'], { environment: true })], /changes more than its code/],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, reason)
  }
})

test('refuses any policy change but removing exactly the Scan statement', () => {
  const widened = policyDoc([...KEEP, statement('Extra', ['dynamodb:*'])])
  const reordered = policyDoc([KEEP[1], KEEP[0]])
  const changedKept = policyDoc([statement('ReadAndCleanRealtimeConnections', ['dynamodb:*']), KEEP[1]])
  const removedOther = policyDoc([statement(SID, ['dynamodb:Scan']), KEEP[1]])
  for (const [changes, reason] of [
    [[policy(OLD_POLICY, widened)], /adds or changes statements/],
    [[policy(OLD_POLICY, changedKept)], /adds or changes statements/],
    [[policy(OLD_POLICY, removedOther)], /removes \['ReadAndCleanRealtimeConnections'\]/],
    [[policy(policyDoc(KEEP), reordered)], /removes \[\], expected exactly|reordered/],
    [[policy(OLD_POLICY, NEW_POLICY, ['update'], { role: 'other' })], /attributes other than the policy document/],
    [[policy(OLD_POLICY, NEW_POLICY, ['delete'])], /not an in-place update/],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, reason)
  }
})

// Owner, 26 Dec 2026: the ping answer. The $default route gains only its response selection, and its route response is
// created with key $default and nothing else.
const route = (afterChanges = { route_response_selection_expression: '$default' }, actions = ['update'], afterUnknown = {}) => ({
  address: ROUTE,
  change: {
    actions,
    before: { api_id: 'a', route_key: '$default', authorization_type: 'NONE', target: 'integrations/i', route_response_selection_expression: null },
    after: { api_id: 'a', route_key: '$default', authorization_type: 'NONE', target: 'integrations/i', ...afterChanges },
    after_unknown: afterUnknown,
  },
})
const routeResponse = (afterChanges = {}, actions = ['create'], afterUnknown = { id: true }) => ({
  address: ROUTE_RESPONSE,
  change: {
    actions,
    before: null,
    after: { api_id: 'a', route_id: 'r', route_response_key: '$default', model_selection_expression: null, response_models: null, ...afterChanges },
    after_unknown: afterUnknown,
  },
})

test('ping answer: accepts the $default route response and the connection Lambda update together', () => {
  const connectionRead = { address: CONNECTION_ARCHIVE, change: { actions: ['read'], before: null, after: {} } }
  const accepted = classify([connectionRead, lambda({}, ['update'], undefined, CONNECTION), route(), routeResponse()])
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.match(accepted.stdout, /^REALTIME_FANOUT_PLAN=CODE_AND_POLICY_UPDATE$/m)
  assert.match(accepted.stdout, /^REALTIME_FANOUT_CODE_CHANGES=aws_lambda_function\.realtime_connection$/m)
  assert.match(accepted.stdout, /^REALTIME_FANOUT_ROUTE_RESPONSE=added$/m)
  const lambdaOnly = classify([lambda({})])
  assert.match(lambdaOnly.stdout, /^REALTIME_FANOUT_ROUTE_RESPONSE=none$/m)
  const done = classify([noop(CONNECTION), noop(ROUTE), noop(ROUTE_RESPONSE)])
  assert.equal(done.stdout.trim(), 'REALTIME_FANOUT_PLAN=NO_CHANGES')
})

test('ping answer: refuses any other change to the route or the route response', () => {
  for (const [changes, reason] of [
    [[route({ route_response_selection_expression: '$default', authorization_type: 'CUSTOM' })], /route update changes \['authorization_type', 'route_response_selection_expression'\]/],
    [[route({ route_response_selection_expression: '$request.body.action' })], /expected only route_response_selection_expression/],
    [[route({ target: 'integrations/other' })], /route update changes/],
    [[route(undefined, ['delete', 'create'])], /not an in-place update/],
    [[route(undefined, ['update'], { target: true })], /unknown values/],
    [[routeResponse({ route_response_key: 'other' })], /route response key is other/],
    [[routeResponse({ response_models: { '$default': 'm' } })], /sets models/],
    [[routeResponse({}, ['update'])], /not a create/],
    [[routeResponse({}, ['create'], { id: true, route_id: true })], /unknown values other than its id/],
    [[routeResponse(), routeResponse()], /Refusing: the plan changes/],
    [[{ address: 'aws_apigatewayv2_route.realtime_connect', change: { actions: ['update'], before: {}, after: {} } }], /Refusing: the plan changes/],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0, JSON.stringify(changes.map((c) => c.address)))
    assert.match(result.stderr, reason)
  }
})

test('ping answer: the Terraform has exactly the route response the classifier allows', () => {
  const terraform = read('../../infra/aws/app/realtime.tf')
  assert.match(terraform, /resource "aws_apigatewayv2_route" "realtime_default" \{(?:(?!\nresource )[\s\S])*route_response_selection_expression = "\$default"\n\}/)
  assert.match(terraform, /resource "aws_apigatewayv2_route_response" "realtime_default" \{\s*api_id\s*=\s*aws_apigatewayv2_api\.realtime\.id\s*route_id\s*=\s*aws_apigatewayv2_route\.realtime_default\.id\s*route_response_key = "\$default"\s*\}/)
  assert.equal((terraform.match(/route_response_selection_expression/g) || []).length, 1)
  assert.equal((terraform.match(/resource "aws_apigatewayv2_route_response"/g) || []).length, 1)
})

test('refuses any other resource, and a repeated address', () => {
  for (const changes of [
    [lambda({}), { address: 'aws_dynamodb_table.realtime_connections', change: { actions: ['update'], before: {}, after: {} } }],
    [{ address: 'aws_iam_role.realtime_fanout', change: { actions: ['update'], before: {}, after: {} } }],
    [{ address: ARCHIVE, change: { actions: ['create'], before: null, after: {} } }],
    [lambda({}), lambda({})],
  ]) {
    const result = classify(changes)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /Refusing: the plan changes/)
  }
})

test('the Terraform the runner applies matches what the classifier allows', () => {
  const terraform = read('../../infra/aws/app/realtime.tf')
  assert.doesNotMatch(terraform, /"dynamodb:Scan"|BroadcastFeedInvalidations/)
  assert.match(terraform, /resource "aws_lambda_function" "realtime_fanout"/)
  assert.match(terraform, /resource "aws_iam_role_policy" "realtime_fanout"/)
  assert.match(terraform, /data "archive_file" "realtime_fanout"/)
})

test('a refused environment change names the Lambda and the variable names, never their values', () => {
  // Run 42618358529 refused an environment change without saying on which Lambda.
  const changed = lambda({ environment: [{ variables: { SITE_URL: 'https://secret-value.example', KEEP: 'same' } }] })
  changed.change.before.environment = [{ variables: { SITE_URL: 'https://old-value.example', KEEP: 'same' } }]
  const refused = classify([changed])
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, new RegExp(`changes more than its code: \\['environment'\\] on ${LAMBDA.replace('.', '\\.')} \\(environment variable names: \\['SITE_URL'\\]\\)`))
  assert.doesNotMatch(refused.stderr, /secret-value|old-value|KEEP/)
  const unknown = classify([lambda({}, ['update'], { last_modified: true, environment: [{ variables: { TOKEN_ARN: true } }] })])
  assert.match(unknown.stderr, /environment variable names: \['TOKEN_ARN'\]/)
})

test('the site URL comes from the canonical public-site-url.txt, not the state copy of the web task', () => {
  // Plan run 42627857003: the state copy would have changed the Cognito email sender's SITE_URL.
  assert.match(script, /SITE_URL_FILE="scripts\/aws\/public-site-url\.txt"/)
  assert.match(script, /PUBLIC_SITE_URL="\$\(tr -d '\[:space:\]' < "\$SITE_URL_FILE"\)"/)
  assert.match(script, /\[\[ "\$PUBLIC_SITE_URL" =~ \^https:\/\/\[a-z0-9\.-\]\+\$ \]\]/)
  assert.match(script, /'site_url': os\.environ\['PUBLIC_SITE_URL'\],/)
  assert.doesNotMatch(script, /NEXT_PUBLIC_SITE_URL/)
  assert.match(script, /git diff --quiet HEAD -- [^\n]*"\$SITE_URL_FILE"/)
})
