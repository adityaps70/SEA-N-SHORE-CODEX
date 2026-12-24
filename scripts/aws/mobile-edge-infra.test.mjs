// Mobile app (owner 14 Dec): guarded release path, Terraform contract and plan classifier for the mobile edge setup
// (the mobile Cognito client, CloudFront /api/mobile/* and the bearer-token WAF rules).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { guardAction } from './guard-value.mjs'

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')
const script = await read('./mobile-edge-infra.sh')
const action = guardAction(await read('./mobile-edge-infra-action.txt'))
const workflow = await read('../../.github/workflows/aws-mobile-edge-infra.yml')
const ci = await read('../../.github/workflows/aws-infra-ci.yml')
const auth = await read('../../infra/aws/app/auth.tf')
const edge = await read('../../infra/aws/app/edge.tf')
const mobileConfig = await read('../../src/features/mobile-api/config.ts')
const mobileAuth = await read('../../src/features/mobile-api/auth.ts')
const deploy = await read('../../.github/workflows/aws-staging-deploy.yml')
const mobileClientSource = await read('../../src/features/mobile-api/mobile-client.ts')
const main = await read('../../infra/aws/app/main.tf')
const block = (text, header) => {
  const start = text.indexOf(header)
  assert.ok(start >= 0, header)
  return text.slice(start, text.indexOf('\n}\n', start))
}
const mobileClient = block(auth, 'resource "aws_cognito_user_pool_client" "mobile"')
const webClient = block(auth, 'resource "aws_cognito_user_pool_client" "web"')
const classifierPath = fileURLToPath(new URL('./check-mobile-edge-plan.py', import.meta.url))

test('the runner is guarded like the other bootstrap-host Terraform runners', () => {
  assert.ok(['plan', 'apply-once'].includes(action))
  assert.match(script, /EXPECTED_ACCOUNT="310356785722"/)
  assert.match(script, /MOBILE_EDGE_INFRA_EXPECTED_SHA/)
  assert.match(script, /jq -e '\.lineage == "197a6fae-9997-636e-e52b-c3ac6da85d90"'/)
  const account = script.search(/get-caller-identity/)
  const lock = script.indexOf('source scripts/aws/bootstrap-terraform-lock.sh')
  assert.ok(account > 0 && lock > account, 'host lock right after the account check')
  assert.match(script, /export TMPDIR="\$TF_TMPDIR"/)
  assert.doesNotMatch(script, /^terraform -chdir="\$APP_DIR" plan /m, 'plans are bounded')
  assert.match(script, /terraform_plan_bounded "\$WORK_DIR\/plan\.log" -chdir="\$APP_DIR" plan /)
  assert.match(script, /TARGETS=\(\n  aws_cognito_user_pool_client\.mobile\n  aws_cloudfront_cache_policy\.mobile_api\n  aws_cloudfront_distribution\.app\n  aws_wafv2_web_acl\.edge\n\)/)
  assert.match(script, /python3 scripts\/aws\/check-mobile-edge-plan\.py "\$WORK_DIR\/plan\.json" \| tee "\$WORK_DIR\/classify\.out"/)
  // Saved-plan apply only, after the plan-only exit, the branch check and the state backup.
  assert.match(script, /terraform -chdir="\$APP_DIR" apply -input=false -no-color "\$WORK_DIR\/mobile-edge\.tfplan"/)
  assert.doesNotMatch(script, /-auto-approve|terraform[^\n]* destroy|state rm|terraform[^\n]* import /)
  const applyAt = script.indexOf('apply -input=false -no-color "$WORK_DIR/mobile-edge.tfplan"')
  assert.ok(script.indexOf('MOBILE_EDGE_INFRA_PLAN_ONLY_NO_APPLY') < applyAt)
  assert.ok(script.indexOf('The mobile edge setup is already applied; nothing to apply.') < applyAt)
  assert.ok(script.indexOf('bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1') < applyAt)
  assert.ok(script.indexOf('STATE_BACKUP_VERSION=') < applyAt)
  assert.match(script, /The mobile edge setup still drifts after apply/)
  // Settings only: never a token, a secret, a user or an email (the probe sends a made-up token).
  assert.doesNotMatch(script, /get-secret-value|SecretString|list-users|initiate-auth|admin-|\.ClientSecret\b/)
  assert.match(script, /\(has\("ClientSecret"\) \| not\)/)

  assert.match(workflow, /name: AWS Mobile Edge Infrastructure/)
  assert.match(workflow, /group: sea-n-shore-mobile-edge-infra\n  cancel-in-progress: false/)
  assert.match(workflow, /GUARD_FILE: scripts\/aws\/mobile-edge-infra-action\.txt\n\s+shell: bash\n\s+run: bash scripts\/aws\/arm-commit-guard\.sh/)
  assert.match(workflow, /environment: staging-apply/)
  assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
  assert.match(workflow, /Guard infrastructure operation against a moved branch/)
  assert.match(workflow, /apply-once is allowed only from an exact branch push/)
  assert.match(workflow, /export MOBILE_EDGE_INFRA_EXPECTED_SHA=\{sha\}/)
  assert.match(workflow, /bash scripts\/aws\/mobile-edge-infra\.sh/)
  assert.match(workflow, /run: node --test scripts\/aws\/mobile-edge-infra\.test\.mjs/)
  assert.match(workflow, /grep -q 'MOBILE_EDGE_PLAN_VERIFIED=true'/)
  assert.match(workflow, /grep -q 'MOBILE_EDGE_INFRA_PLAN_ONLY_NO_APPLY'/)
  assert.match(workflow, /grep -q 'MOBILE_EDGE_INFRA_APPLY_VERIFIED=true'/)
  assert.doesNotMatch(workflow, /refresh.rotation|REFRESH_ROTATION/i)
  const on = workflow.split('\njobs:')[0]
  const runnerFiles = ['infra/aws/app/auth.tf', 'infra/aws/app/edge.tf', 'scripts/aws/check-mobile-edge-plan.py', 'scripts/aws/mobile-edge-infra.sh', 'scripts/aws/mobile-edge-infra.test.mjs']
  for (const path of [...runnerFiles, 'scripts/aws/mobile-edge-infra-action.txt', '.github/workflows/aws-mobile-edge-infra.yml']) {
    assert.ok(on.includes(`- ${path}\n`), path)
  }
  assert.ok(workflow.includes(`RUNNER_FILES: "${runnerFiles.join(' ')}"`))
  for (const path of runnerFiles.slice(0, 3)) assert.ok(script.includes(`  ${path} \\\n`), `the runner refuses a dirty ${path}`)
  assert.match(ci, /node --test scripts\/aws\/mobile-edge-infra\.test\.mjs/)
})

test('the mobile client and cache policy are planned by this runner only', async () => {
  const dir = new URL('./', import.meta.url)
  const owners = []
  for (const name of (await readdir(dir)).filter((n) => n.endsWith('.sh'))) {
    const text = await readFile(new URL(name, dir), 'utf8')
    if (/aws_cognito_user_pool_client\.mobile\b/.test(text)) owners.push(name)
  }
  // Sign in with Apple (January 2027) also plans the mobile client, and may only add ALLOW_CUSTOM_AUTH to it
  // (scripts/aws/check-apple-sign-in-plan.py).
  assert.deepEqual(owners, ['apple-sign-in-infra.sh', 'mobile-edge-infra.sh'])
  const apple = await readFile(new URL('check-apple-sign-in-plan.py', dir), 'utf8')
  assert.match(apple, /    if changed != \{'explicit_auth_flows'\}:\n        refuse\(f'the mobile client update changes more than its sign-in flows/)
  assert.match(apple, /FLOWS_AFTER = \['ALLOW_CUSTOM_AUTH', 'ALLOW_USER_PASSWORD_AUTH', 'ALLOW_USER_SRP_AUTH'\]/)
})

test('the live mobile-client check expects the flows Sign in with Apple applied (22 Dec)', () => {
  // Run 51579538290 (24 Dec) applied its firewall change, then stopped here: the check still expected password + SRP only.
  assert.match(script, /\(\.ExplicitAuthFlows \| sort\) == \["ALLOW_CUSTOM_AUTH", "ALLOW_USER_PASSWORD_AUTH", "ALLOW_USER_SRP_AUTH"\]/)
})

test('post-apply evidence reads the live client, web ACL, distribution and a request through the edge', () => {
  const markers = ['MOBILE_EDGE_DRIFT_FREE', 'MOBILE_CLIENT_VERIFIED', 'WAF_BEARER_RATE_LIMIT_VERIFIED', 'MOBILE_API_CACHE_POLICY_VERIFIED', 'MOBILE_API_BEHAVIOR_VERIFIED', 'MOBILE_BEARER_REACHES_ORIGIN', 'MOBILE_CONFIG_LIVE', 'PUBLIC_SITE_LIVE_VERIFIED', 'MOBILE_EDGE_INFRA_APPLY_VERIFIED']
  let last = script.indexOf('apply -input=false -no-color "$WORK_DIR/mobile-edge.tfplan"')
  for (const marker of markers) {
    const at = script.indexOf(`echo "${marker}=true"`)
    assert.ok(at > last, `${marker} after the step before it`)
    last = at
  }
  assert.match(script, /aws cloudfront wait distribution-deployed --id "\$CF_ID"/)
  assert.match(script, /grep -qi '\^www-authenticate: Bearer error="invalid_token"'/)
  // The probe's made-up token is shaped like a JWT, as the app's readBearerToken requires; any other shape reads as no
  // token and gets plain "Bearer" (16 Dec: the first apply's probe used one and failed after a good apply).
  const probeToken = script.match(/^PROBE_TOKEN="([^"]+)"$/m)?.[1]
  assert.ok(probeToken)
  const jwtShape = mobileAuth.match(/const JWT_SHAPE = \/(.+)\/\n/)?.[1]
  assert.ok(jwtShape)
  assert.match(probeToken, new RegExp(jwtShape))
  assert.match(script, /-H "Authorization: Bearer \$PROBE_TOKEN" "\$\{PUBLIC_SITE_URL%\/\}\/api\/mobile\/v1\/me"/)
  assert.doesNotMatch(script, /not-a-real-token/)
  assert.match(script, /\(\.CallbackURLs \| sort\) == \["net\.seanshore\.app\.preview:\/\/auth\/callback", "net\.seanshore\.app:\/\/auth\/callback"\]/)
  assert.match(script, /\.Statement\.RateBasedStatement\.Limit == 1000/)
  // The client id is printed for the deploy PR: it is public (the app ships it), and matches the app's check.
  assert.match(script, /\[\[ "\$MOBILE_CLIENT_ID" =~ \^\[a-z0-9\]\{10,128\}\$ \]\]\n/)
  assert.match(script, /echo "AWS_COGNITO_MOBILE_CLIENT_ID=\$MOBILE_CLIENT_ID"/)
})

test('Terraform: the mobile client is the web client\'s twin for the app (no secret, the app\'s and the preview APK\'s callbacks only)', () => {
  const callback = mobileConfig.match(/export const MOBILE_AUTH_REDIRECT_URI = '([^']+)'/)[1]
  // The store app's callback is the one the server hands the app; the staff test APK (net.seanshore.app.preview,
  // owner 14 Dec) has its own, so the store app id stays free.
  assert.equal(callback, 'net.seanshore.app://auth/callback')
  assert.match(mobileClient, /callback_urls\s+= \["net\.seanshore\.app:\/\/auth\/callback", "net\.seanshore\.app\.preview:\/\/auth\/callback"\]\n/)
  assert.match(mobileClient, /generate_secret\s+= false\n/)
  // January 2027: Sign in with Apple adds CUSTOM_AUTH (apple-sign-in.tf), on this client only.
  assert.match(mobileClient, /explicit_auth_flows = \[\n    "ALLOW_CUSTOM_AUTH",\n    "ALLOW_USER_PASSWORD_AUTH",\n    "ALLOW_USER_SRP_AUTH",\n  \]/)
  assert.match(mobileClient, /refresh_token_rotation \{\n    feature                    = "ENABLED"\n    retry_grace_period_seconds = 60\n  \}/)
  assert.match(mobileClient, /access_token_validity  = 60\n  id_token_validity      = 60\n  refresh_token_validity = 3650\n/)
  assert.match(mobileClient, /enable_token_revocation\s+= true/)
  assert.doesNotMatch(mobileClient, /logout_urls|ALLOW_REFRESH_TOKEN_AUTH|implicit|client_credentials|https?:\/\//)
  for (const line of ['allowed_oauth_scopes', 'supported_identity_providers']) {
    assert.equal(mobileClient.match(new RegExp(`\n  ${line}\\s+= (.+)\n`))[1], webClient.match(new RegExp(`\n  ${line}\\s+= (.+)\n`))[1], line)
  }
  // The web task gets the id from the deploy (follow-up PR), so no other runner's targeted plan pulls the client in.
  assert.doesNotMatch(main, /aws_cognito_user_pool_client\.mobile/)
})

test('Terraform: the WAF and CloudFront pieces the classifier expects', () => {
  assert.match(edge, /name     = "PerBearerRateLimit"\n    priority = 23\n/)
  // Batches 2 and 8 of the Jan 2027 route plan: profile, support and learn/answers join the app's exact text paths.
  assert.match(edge, /regex_string = "\^\/api\/mobile\/v1\/\(messages\|reports\|posts\|comments\|account\/delete\|profile\|support\|learn\/answers\)\$"/)
  assert.match(edge, /path_pattern             = "\/api\/mobile\/\*"\n    target_origin_id         = "sea-n-shore-staging-alb"\n    viewer_protocol_policy   = "https-only"/)
  assert.match(edge, /items = \["Authorization", "x-sns-viewer-host"\]/)
  // The mobile behavior is the last ordered behavior (the classifier requires an append, not an insert).
  const behaviors = [...edge.matchAll(/path_pattern\s+= "([^"]+)"/g)].map((m) => m[1])
  assert.equal(behaviors.at(-1), '/api/mobile/*')
})

// ---- Classifier fixtures: Terraform plan JSON shapes (list blocks, empty optional blocks as []). ----
const NONE = [{ priority: 0, type: 'NONE' }]
const LOWER = [{ priority: 0, type: 'LOWERCASE' }]
const emptyFieldToMatch = { all_query_arguments: [], body: [], cookies: [], header_order: [], headers: [], ja3_fingerprint: [], json_body: [], method: [], query_string: [], single_header: [], single_query_argument: [], uri_path: [] }
const field = (set) => [{ ...emptyFieldToMatch, ...set }]
const byteMatch = (fieldSet, constraint, value, transforms) => ({ byte_match_statement: [{ field_to_match: field(fieldSet), positional_constraint: constraint, search_string: value, text_transformation: transforms }] })
const bearer = () => byteMatch({ single_header: [{ name: 'authorization' }] }, 'STARTS_WITH', 'bearer ', LOWER)
const notStatement = (statement) => ({ not_statement: [{ statement: [statement] }] })
const visibility = (metric) => [{ cloudwatch_metrics_enabled: true, metric_name: metric, sampled_requests_enabled: true }]
const ruleExtras = { captcha_config: [], challenge_config: [], override_action: [], rule_label: [] }
const media = () => notStatement(byteMatch({ uri_path: [{}] }, 'STARTS_WITH', '/m/', NONE))

const wafBefore = () => ({
  name: 'sea-n-shore-staging-edge',
  scope: 'CLOUDFRONT',
  capacity: 760,
  lock_token: 'token-before',
  default_action: [{ allow: [{ custom_request_handling: [] }], block: [] }],
  custom_response_body: [],
  token_domains: null,
  tags: { Project: 'sea-n-shore' },
  visibility_config: visibility('sea-n-shore-staging-edge'),
  rule: [
    { ...ruleExtras, name: 'AWSManagedRulesCommonRuleSet', priority: 10, action: [], override_action: [{ count: [], none: [{}] }], statement: [{ managed_rule_group_statement: [{ name: 'AWSManagedRulesCommonRuleSet', vendor_name: 'AWS', rule_action_override: [{ name: 'SizeRestrictions_BODY', action_to_use: [{ count: [{ custom_request_handling: [] }] }] }] }] }], visibility_config: visibility('common') },
    { ...ruleExtras, name: 'BlockManagedBodyXssExceptProfileMedia', priority: 15, action: [{ block: [{ custom_response: [] }] }], statement: [{ and_statement: [{ statement: [
      { label_match_statement: [{ key: 'awswaf:managed:aws:core-rule-set:CrossSiteScripting_Body', scope: 'LABEL' }] },
      notStatement({ and_statement: [{ statement: [byteMatch({ method: [{}] }, 'EXACTLY', 'POST', NONE), byteMatch({ uri_path: [{}] }, 'EXACTLY', '/profile', NONE)] }] }),
    ] }] }], visibility_config: visibility('xss') },
    { ...ruleExtras, name: 'PerIpRateLimit', priority: 20, action: [{ block: [{ custom_response: [] }] }], statement: [{ rate_based_statement: [{ aggregate_key_type: 'IP', custom_key: [], evaluation_window_sec: 300, forwarded_ip_config: [], limit: 2000, scope_down_statement: [{ and_statement: [{ statement: [
      media(),
      notStatement({ size_constraint_statement: [{ comparison_operator: 'GT', size: 0, field_to_match: field({ cookies: [{ match_pattern: [{ all: [], included_cookies: ['sns_cognito_refresh'], excluded_cookies: null }], match_scope: 'VALUE', oversize_handling: 'MATCH' }] }), text_transformation: NONE }] }),
    ] }] }] }] }], visibility_config: visibility('ip') },
    { ...ruleExtras, name: 'PerSessionRateLimit', priority: 21, action: [{ block: [{ custom_response: [] }] }], statement: [{ rate_based_statement: [{ aggregate_key_type: 'CUSTOM_KEYS', custom_key: [{ cookie: [{ name: 'sns_cognito_refresh', text_transformation: NONE }], header: [], ip: [] }], evaluation_window_sec: 300, forwarded_ip_config: [], limit: 1000, scope_down_statement: [media()] }] }], visibility_config: visibility('session') },
    { ...ruleExtras, name: 'PerIpCeiling', priority: 22, action: [{ block: [{ custom_response: [] }] }], statement: [{ rate_based_statement: [{ aggregate_key_type: 'IP', custom_key: [], evaluation_window_sec: 300, forwarded_ip_config: [], limit: 20000, scope_down_statement: [media()] }] }], visibility_config: visibility('ceiling') },
  ],
})
const ruleNamed = (waf, name) => waf.rule.find((r) => r.name === name)
const bearerRule = () => ({
  ...ruleExtras,
  name: 'PerBearerRateLimit',
  priority: 23,
  action: [{ allow: [], block: [{ custom_response: [] }], count: [] }],
  statement: [{ rate_based_statement: [{
    aggregate_key_type: 'CUSTOM_KEYS',
    custom_key: [{ cookie: [], header: [{ name: 'authorization', text_transformation: NONE }], ip: [], query_string: [] }],
    evaluation_window_sec: 300,
    forwarded_ip_config: [],
    limit: 1000,
    scope_down_statement: [bearer()],
  }] }],
  visibility_config: visibility('sea-n-shore-staging-bearer-rate-limit'),
})
const TEXT_PATHS = '^/api/mobile/v1/(messages|reports|posts|comments|account/delete|profile|support|learn/answers)$'
// The list the first apply (16 Dec) left live; the checker lets a later plan move from it to TEXT_PATHS only.
const PREVIOUS_TEXT_PATHS = '^/api/mobile/v1/(messages|reports|posts|comments|account/delete)$'
const xssExemption = (paths = TEXT_PATHS) => notStatement({ and_statement: [{ statement: [
  byteMatch({ method: [{}] }, 'EXACTLY', 'POST', NONE),
  { regex_match_statement: [{ field_to_match: field({ uri_path: [{}] }), regex_string: paths, text_transformation: NONE }] },
  bearer(),
  byteMatch({ single_header: [{ name: 'content-type' }] }, 'STARTS_WITH', 'application/json', LOWER),
] }] })
const wafAfter = (paths = TEXT_PATHS) => {
  const waf = wafBefore()
  waf.lock_token = 'token-before'
  waf.capacity = 790
  ruleNamed(waf, 'BlockManagedBodyXssExceptProfileMedia').statement[0].and_statement[0].statement.push(xssExemption(paths))
  ruleNamed(waf, 'PerIpRateLimit').statement[0].rate_based_statement[0].scope_down_statement[0].and_statement[0].statement.push(notStatement(bearer()))
  waf.rule.push(bearerRule())
  return waf
}

const functionAssociation = [{ event_type: 'viewer-request', function_arn: 'arn:aws:cloudfront::310356785722:function/sea-n-shore-staging-canonical-host-redirect' }]
const oldBehavior = (path, policy) => ({ path_pattern: path, target_origin_id: 'sea-n-shore-staging-alb', viewer_protocol_policy: 'redirect-to-https', allowed_methods: ['GET', 'HEAD'], cached_methods: ['GET', 'HEAD'], compress: true, cache_policy_id: policy, origin_request_policy_id: '', function_association: functionAssociation, lambda_function_association: [], grpc_config: [{ enabled: false }], default_ttl: 0, min_ttl: 0, max_ttl: 0, field_level_encryption_id: '', realtime_log_config_arn: '', response_headers_policy_id: '', smooth_streaming: false, trusted_key_groups: [], trusted_signers: [], forwarded_values: [] })
const mobileBehavior = () => ({ path_pattern: '/api/mobile/*', target_origin_id: 'sea-n-shore-staging-alb', viewer_protocol_policy: 'https-only', allowed_methods: ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT'], cached_methods: ['GET', 'HEAD'], compress: true, origin_request_policy_id: 'b689b0a8-53d0-40ab-baf2-68738e2966ac', function_association: functionAssociation, lambda_function_association: [], default_ttl: null, min_ttl: 0, max_ttl: null, field_level_encryption_id: '', realtime_log_config_arn: '', response_headers_policy_id: '', smooth_streaming: false, trusted_key_groups: [], trusted_signers: [], forwarded_values: [] })
const distributionBefore = () => ({ id: 'E000000000TEST', aliases: ['seanshore.net'], enabled: true, web_acl_id: 'arn:aws:wafv2:us-east-1:310356785722:global/webacl/x', etag: 'E1', ordered_cache_behavior: [oldBehavior('/_next/static/*', 'p1'), oldBehavior('/api/public/company-logo/*', 'p2')], default_cache_behavior: [{ cache_policy_id: 'p0' }], tags: {} })
const distributionAfter = () => {
  const d = distributionBefore()
  delete d.etag
  d.ordered_cache_behavior.push(mobileBehavior())
  return d
}
const distributionUnknown = () => ({ etag: true, last_modified_time: true, ordered_cache_behavior: [{}, {}, { cache_policy_id: true, grpc_config: true }] })

const clientAfter = () => ({
  name: 'sea-n-shore-staging-mobile', user_pool_id: 'ap-south-1_TEST', generate_secret: false, prevent_user_existence_errors: 'ENABLED', enable_token_revocation: true,
  enable_propagate_additional_user_context_data: false, explicit_auth_flows: ['ALLOW_USER_SRP_AUTH', 'ALLOW_CUSTOM_AUTH', 'ALLOW_USER_PASSWORD_AUTH'],
  refresh_token_rotation: [{ feature: 'ENABLED', retry_grace_period_seconds: 60 }], supported_identity_providers: ['COGNITO', 'Google'],
  allowed_oauth_flows_user_pool_client: true, allowed_oauth_flows: ['code'], allowed_oauth_scopes: ['openid', 'email', 'profile', 'aws.cognito.signin.user.admin'],
  callback_urls: ['net.seanshore.app.preview://auth/callback', 'net.seanshore.app://auth/callback'], logout_urls: null, default_redirect_uri: null, access_token_validity: 60, id_token_validity: 60, refresh_token_validity: 3650,
  token_validity_units: [{ access_token: 'minutes', id_token: 'minutes', refresh_token: 'days' }], analytics_configuration: [], auth_session_validity: 3,
})
const policyAfter = () => ({
  name: 'sea-n-shore-staging-mobile-api', comment: 'Mobile API', min_ttl: 0, default_ttl: 0, max_ttl: 300,
  parameters_in_cache_key_and_forwarded_to_origin: [{
    enable_accept_encoding_brotli: true, enable_accept_encoding_gzip: true,
    cookies_config: [{ cookie_behavior: 'none', cookies: [] }],
    headers_config: [{ header_behavior: 'whitelist', headers: [{ items: ['x-sns-viewer-host', 'Authorization'] }] }],
    query_strings_config: [{ query_string_behavior: 'all', query_strings: [] }],
  }],
})

const change = (address, actions, before, after, afterUnknown = {}) => ({ address, mode: 'managed', change: { actions, before, after, after_unknown: afterUnknown } })
const noop = (address) => ({ address, mode: 'managed', change: { actions: ['no-op'], before: { a: 1 }, after: { a: 1 }, after_unknown: {} } })
const validPlan = () => [
  change('aws_cognito_user_pool_client.mobile', ['create'], null, clientAfter(), { id: true, client_secret: true }),
  change('aws_cloudfront_cache_policy.mobile_api', ['create'], null, policyAfter(), { id: true, etag: true }),
  change('aws_cloudfront_distribution.app', ['update'], distributionBefore(), distributionAfter(), distributionUnknown()),
  change('aws_wafv2_web_acl.edge', ['update'], wafBefore(), wafAfter(), { capacity: true, lock_token: true }),
  noop('aws_cognito_user_pool.app'),
  noop('aws_cloudfront_function.canonical_host_redirect'),
  { address: 'data.aws_cloudfront_origin_request_policy.all_viewer_except_host', mode: 'data', change: { actions: ['read'] } },
]
const edit = (address, fn) => validPlan().map((r) => (r.address === address && fn(r.change), r))

async function classify(resourceChanges) {
  const dir = await mkdtemp(join(tmpdir(), 'mobile-edge-plan-'))
  try {
    const planPath = join(dir, 'plan.json')
    await writeFile(planPath, JSON.stringify({ resource_changes: resourceChanges }))
    const run = spawnSync('python3', [classifierPath, planPath], { encoding: 'utf8' })
    return { ok: run.status === 0, output: `${run.stdout}${run.stderr}` }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('the classifier accepts exactly the approved plan', async () => {
  const accepted = await classify(validPlan())
  assert.equal(accepted.ok, true, accepted.output)
  for (const line of [
    'MOBILE_CLIENT_PLANNED=create|no-secret|password,srp|rotation=60|refresh=3650d|callback=app,preview',
    'MOBILE_API_CACHE_POLICY_PLANNED=create|Authorization,x-sns-viewer-host|ttl=0/0/300',
    'APP_DISTRIBUTION_PLANNED=update|+/api/mobile/*|https-only|all-methods|mobile_api',
    'WAF_PLANNED=update|+PerBearerRateLimit|PerIpRateLimit+bearer-exclusion|body-xss+mobile-exemption|other-rules-unchanged',
    'MOBILE_EDGE_PLAN=CHANGES',
    'MOBILE_EDGE_PLAN_CHANGES=4',
  ]) assert.ok(accepted.output.includes(line), line)
  // With Google off, Cognito alone is fine too.
  const cognitoOnly = await classify(edit('aws_cognito_user_pool_client.mobile', (c) => (c.after.supported_identity_providers = ['COGNITO'])))
  assert.equal(cognitoOnly.ok, true, cognitoOnly.output)
})

test('after the apply an empty plan reads as no changes, and apply-once refuses it', async () => {
  const result = await classify([noop('aws_wafv2_web_acl.edge'), noop('aws_cloudfront_distribution.app')])
  assert.equal(result.ok, true, result.output)
  assert.match(result.output, /MOBILE_EDGE_PLAN=NO_CHANGES/)
  assert.match(script, /if grep -qx 'MOBILE_EDGE_PLAN=NO_CHANGES' "\$WORK_DIR\/classify\.out"; then\n  echo "The mobile edge setup is already applied; nothing to apply\." >&2\n  exit 1/)
})

test('the classifier refuses anything outside the approved plan', async () => {
  const CLIENT = 'aws_cognito_user_pool_client.mobile'
  const POLICY = 'aws_cloudfront_cache_policy.mobile_api'
  const DIST = 'aws_cloudfront_distribution.app'
  const WAF = 'aws_wafv2_web_acl.edge'
  const lastBehavior = (c) => c.after.ordered_cache_behavior.at(-1)
  const cases = [
    ['an unrelated change', [...validPlan(), change('aws_ecs_service.web', ['update'], { desired_count: 2 }, { desired_count: 1 })], /unexpected change aws_ecs_service\.web/],
    ['a web client change', [...validPlan(), change('aws_cognito_user_pool_client.web', ['update'], { name: 'w' }, { name: 'x' })], /unexpected change aws_cognito_user_pool_client\.web/],
    ['replacing the distribution', edit(DIST, (c) => (c.actions = ['delete', 'create'])), /may only be updated/],
    ['replacing the web ACL', edit(WAF, (c) => (c.actions = ['create', 'delete'])), /may only be updated/],
    ['the policy without the behavior', validPlan().filter((r) => r.address !== DIST), /created only together with the \/api\/mobile\/\* behavior/],
    ['the behavior without the policy', validPlan().filter((r) => r.address !== POLICY), /added only together with its cache policy/],
    // Client
    ['a client secret', edit(CLIENT, (c) => (c.after.generate_secret = true)), /no secret/],
    ['no custom auth', edit(CLIENT, (c) => (c.after.explicit_auth_flows = ['ALLOW_USER_SRP_AUTH', 'ALLOW_USER_PASSWORD_AUTH'])), /only password, SRP and Apple custom-auth/],
    ['REFRESH_TOKEN_AUTH', edit(CLIENT, (c) => c.after.explicit_auth_flows.push('ALLOW_REFRESH_TOKEN_AUTH')), /only password, SRP and Apple custom-auth/],
    ['rotation off', edit(CLIENT, (c) => (c.after.refresh_token_rotation = [])), /rotation must be ENABLED/],
    ['a 30-day refresh token', edit(CLIENT, (c) => (c.after.refresh_token_validity = 30)), /3650 days/],
    ['day-long access tokens', edit(CLIENT, (c) => (c.after.access_token_validity = 1440)), /60 minutes/],
    ['revocation off', edit(CLIENT, (c) => (c.after.enable_token_revocation = false)), /revocation/],
    ['a web callback', edit(CLIENT, (c) => c.after.callback_urls.push('https://evil.example/cb')), /return only to net\.seanshore\.app/],
    ['the preview callback only', edit(CLIENT, (c) => (c.after.callback_urls = ['net.seanshore.app.preview://auth/callback'])), /return only to/],
    ['the store callback only', edit(CLIENT, (c) => (c.after.callback_urls = ['net.seanshore.app://auth/callback'])), /return only to/],
    ['a look-alike preview scheme', edit(CLIENT, (c) => (c.after.callback_urls[0] = 'net.seanshore.app.previews://auth/callback')), /return only to/],
    ['a logout URL', edit(CLIENT, (c) => (c.after.logout_urls = ['https://seanshore.net'])), /return only to/],
    ['the implicit flow', edit(CLIENT, (c) => c.after.allowed_oauth_flows.push('implicit')), /authorization code flow/],
    ['an extra scope', edit(CLIENT, (c) => c.after.allowed_oauth_scopes.push('phone')), /OAuth scopes/],
    ['another identity provider', edit(CLIENT, (c) => c.after.supported_identity_providers.push('Facebook')), /only Cognito and Google/],
    ['a different name', edit(CLIENT, (c) => (c.after.name = 'other')), /named sea-n-shore-staging-mobile/],
    // Policy
    ['cookies in the key', edit(POLICY, (c) => (c.after.parameters_in_cache_key_and_forwarded_to_origin[0].cookies_config[0].cookie_behavior = 'all')), /cache policy must key/],
    ['no Authorization', edit(POLICY, (c) => (c.after.parameters_in_cache_key_and_forwarded_to_origin[0].headers_config[0].headers[0].items = ['x-sns-viewer-host'])), /cache policy must key/],
    ['a longer TTL', edit(POLICY, (c) => (c.after.max_ttl = 86400)), /cache policy must key/],
    ['a default TTL', edit(POLICY, (c) => (c.after.default_ttl = 60)), /cache policy must key/],
    // Distribution
    ['another distribution setting', edit(DIST, (c) => (c.after.web_acl_id = '')), /only its ordered behaviors, not: web_acl_id/],
    ['an alias change', edit(DIST, (c) => c.after.aliases.push('evil.example')), /not: aliases/],
    ['a changed existing behavior', edit(DIST, (c) => (c.after.ordered_cache_behavior[0].cache_policy_id = 'other')), /existing ordered behaviors must stay/],
    ['the behavior inserted first', edit(DIST, (c) => c.after.ordered_cache_behavior.unshift(c.after.ordered_cache_behavior.pop())), /existing ordered behaviors must stay|new behavior must be/],
    ['two behaviors added', edit(DIST, (c) => c.after.ordered_cache_behavior.push(mobileBehavior())), /exactly one ordered behavior/],
    ['a wider path', edit(DIST, (c) => (lastBehavior(c).path_pattern = '/api/*')), /new behavior must be/],
    ['redirect to https', edit(DIST, (c) => (lastBehavior(c).viewer_protocol_policy = 'redirect-to-https')), /new behavior must be/],
    ['another origin', edit(DIST, (c) => (lastBehavior(c).target_origin_id = 'media')), /new behavior must be/],
    ['no origin request policy', edit(DIST, (c) => (lastBehavior(c).origin_request_policy_id = '')), /new behavior must be/],
    ['a Lambda', edit(DIST, (c) => lastBehavior(c).lambda_function_association.push({ event_type: 'origin-request', lambda_arn: 'x' })), /new behavior must be/],
    ['no canonical function', edit(DIST, (c) => (lastBehavior(c).function_association = [])), /new behavior must be/],
    ['POST cached', edit(DIST, (c) => lastBehavior(c).cached_methods.push('POST')), /new behavior must be/],
    ['an existing cache policy', edit(DIST, (c) => ((lastBehavior(c).cache_policy_id = 'p0'), (c.after_unknown.ordered_cache_behavior[2] = {}))), /mobile_api cache policy created by this plan/],
    // WAF
    ['another web ACL setting', edit(WAF, (c) => (c.after.default_action = [{ allow: [], block: [{ custom_response: [] }] }])), /only its rules, not: default_action/],
    ['a dropped rule', edit(WAF, (c) => (c.after.rule = c.after.rule.filter((r) => r.name !== 'PerIpCeiling'))), /keep its rules and add only PerBearerRateLimit/],
    ['an extra rule', edit(WAF, (c) => c.after.rule.push({ ...bearerRule(), name: 'Extra', priority: 30 })), /keep its rules and add only PerBearerRateLimit/],
    ['a higher bearer limit', edit(WAF, (c) => (ruleNamed(c.after, 'PerBearerRateLimit').statement[0].rate_based_statement[0].limit = 5000)), /exactly 1,000 requests per 5 minutes/],
    ['the bearer rule only counting', edit(WAF, (c) => (ruleNamed(c.after, 'PerBearerRateLimit').action = [{ allow: [], block: [], count: [{ custom_request_handling: [] }] }])), /exactly 1,000 requests per 5 minutes/],
    ['the bearer rule keyed by IP', edit(WAF, (c) => (ruleNamed(c.after, 'PerBearerRateLimit').statement[0].rate_based_statement[0].aggregate_key_type = 'IP')), /exactly 1,000 requests per 5 minutes/],
    ['the bearer rule on every request', edit(WAF, (c) => (ruleNamed(c.after, 'PerBearerRateLimit').statement[0].rate_based_statement[0].scope_down_statement = [])), /exactly 1,000 requests per 5 minutes/],
    ['a changed ceiling', edit(WAF, (c) => (ruleNamed(c.after, 'PerIpCeiling').statement[0].rate_based_statement[0].limit = 40000)), /rule PerIpCeiling must not change/],
    ['a changed session limit', edit(WAF, (c) => (ruleNamed(c.after, 'PerSessionRateLimit').priority = 25)), /rule PerSessionRateLimit must not change/],
    ['managed rules changed', edit(WAF, (c) => (ruleNamed(c.after, 'AWSManagedRulesCommonRuleSet').statement[0].managed_rule_group_statement[0].rule_action_override = [])), /rule AWSManagedRulesCommonRuleSet must not change/],
    ['a higher IP limit', edit(WAF, (c) => (ruleNamed(c.after, 'PerIpRateLimit').statement[0].rate_based_statement[0].limit = 4000)), /PerIpRateLimit may only add the bearer-token exclusion/],
    ['the cookie skip dropped', edit(WAF, (c) => ruleNamed(c.after, 'PerIpRateLimit').statement[0].rate_based_statement[0].scope_down_statement[0].and_statement[0].statement.splice(1, 1)), /PerIpRateLimit may only add/],
    ['a looser IP exclusion', edit(WAF, (c) => (ruleNamed(c.after, 'PerIpRateLimit').statement[0].rate_based_statement[0].scope_down_statement[0].and_statement[0].statement[2] = notStatement(byteMatch({ single_header: [{ name: 'authorization' }] }, 'CONTAINS', 'b', LOWER)))), /must end with exactly the mobile statement/],
    ['no IP exclusion', edit(WAF, (c) => ruleNamed(c.after, 'PerIpRateLimit').statement[0].rate_based_statement[0].scope_down_statement[0].and_statement[0].statement.pop()), /must end with exactly the mobile statement|PerIpRateLimit may only add/],
    ['a wider XSS path', edit(WAF, (c) => (ruleNamed(c.after, 'BlockManagedBodyXssExceptProfileMedia').statement[0].and_statement[0].statement[2] = notStatement({ regex_match_statement: [{ field_to_match: field({ uri_path: [{}] }), regex_string: '^/api/mobile/', text_transformation: NONE }] }))), /must end with exactly the mobile statement/],
    ['the XSS paths without account/delete', edit(WAF, (c) => (ruleNamed(c.after, 'BlockManagedBodyXssExceptProfileMedia').statement[0].and_statement[0].statement[2].not_statement[0].statement[0].and_statement[0].statement[1].regex_match_statement[0].regex_string = '^/api/mobile/v1/(messages|reports|posts|comments)$')), /must end with exactly the mobile statement/],
    ['a wider account path', edit(WAF, (c) => (ruleNamed(c.after, 'BlockManagedBodyXssExceptProfileMedia').statement[0].and_statement[0].statement[2].not_statement[0].statement[0].and_statement[0].statement[1].regex_match_statement[0].regex_string = '^/api/mobile/v1/(messages|reports|posts|comments|account/.*)$')), /must end with exactly the mobile statement/],
    ['an XSS exemption without the bearer', edit(WAF, (c) => ruleNamed(c.after, 'BlockManagedBodyXssExceptProfileMedia').statement[0].and_statement[0].statement[2].not_statement[0].statement[0].and_statement[0].statement.splice(2, 1)), /must end with exactly the mobile statement/],
    ['the /profile exemption changed', edit(WAF, (c) => (ruleNamed(c.after, 'BlockManagedBodyXssExceptProfileMedia').statement[0].and_statement[0].statement[1].not_statement[0].statement[0].and_statement[0].statement[1].byte_match_statement[0].search_string = '/')), /may only add the exact mobile text-route exemption/],
    ['the XSS block counting', edit(WAF, (c) => (ruleNamed(c.after, 'BlockManagedBodyXssExceptProfileMedia').action = [{ count: [{}] }])), /may only add the exact mobile text-route exemption/],
  ]
  for (const [label, plan, pattern] of cases) {
    const result = await classify(plan)
    assert.equal(result.ok, false, `${label} must be refused:\n${result.output}`)
    assert.match(result.output, pattern, label)
  }
})

// Batch 2 (Jan 2027 route plan): after the first apply, the only change this runner may make is the path list.
const pathsPlan = (before = wafAfter(PREVIOUS_TEXT_PATHS), after = wafAfter(TEXT_PATHS)) => [
  noop('aws_cognito_user_pool_client.mobile'),
  noop('aws_cloudfront_cache_policy.mobile_api'),
  noop('aws_cloudfront_distribution.app'),
  change('aws_wafv2_web_acl.edge', ['update'], before, after, { capacity: true, lock_token: true }),
]
const xssPathOf = (waf) => ruleNamed(waf, 'BlockManagedBodyXssExceptProfileMedia').statement[0].and_statement[0].statement.at(-1)
  .not_statement[0].statement[0].and_statement[0].statement[1].regex_match_statement[0]

test('after the first apply, the classifier accepts moving the text paths to add profile, support and learn/answers, and nothing else', async () => {
  const accepted = await classify(pathsPlan())
  assert.equal(accepted.ok, true, accepted.output)
  assert.ok(accepted.output.includes('WAF_PLANNED=update|body-xss-mobile-paths+profile+support+learn-answers|other-rules-unchanged'))
  assert.ok(accepted.output.includes('MOBILE_EDGE_PLAN_CHANGES=1'))
})

test('after the first apply, the classifier refuses any other path list or any other WAF change', async () => {
  const withAfter = (fn) => { const after = wafAfter(TEXT_PATHS); fn(after); return pathsPlan(undefined, after) }
  const withBefore = (fn) => { const before = wafAfter(PREVIOUS_TEXT_PATHS); fn(before); return pathsPlan(before) }
  const cases = [
    ['a wider path list', withAfter((w) => (xssPathOf(w).regex_string = '^/api/mobile/v1/(messages|reports|posts|comments|account/delete|profile|support|learn/answers|.*)$')), /must end with exactly the mobile statement/],
    ['a prefix instead of exact paths', withAfter((w) => (xssPathOf(w).regex_string = '^/api/mobile/v1/(messages|reports|posts|comments|account/delete|profile|support|learn/answers)')), /must end with exactly the mobile statement/],
    ['a live list that is not the previous one', withBefore((w) => (xssPathOf(w).regex_string = '^/api/mobile/v1/(messages|reports)$')), /\(live\) must end with exactly the mobile statement/],
    ['GET exempted too', withAfter((w) => (ruleNamed(w, 'BlockManagedBodyXssExceptProfileMedia').statement[0].and_statement[0].statement.at(-1).not_statement[0].statement[0].and_statement[0].statement.splice(0, 1))), /must end with exactly the mobile statement/],
    ['the bearer limit changed', withAfter((w) => (ruleNamed(w, 'PerBearerRateLimit').statement[0].rate_based_statement[0].limit = 5000)), /rule PerBearerRateLimit must not change/],
    ['the IP limit changed', withAfter((w) => (ruleNamed(w, 'PerIpRateLimit').statement[0].rate_based_statement[0].limit = 4000)), /rule PerIpRateLimit must not change/],
    ['a rule removed', withAfter((w) => (w.rule = w.rule.filter((r) => r.name !== 'PerIpCeiling'))), /must keep exactly its rules/],
    ['the /profile media exemption changed', withAfter((w) => (ruleNamed(w, 'BlockManagedBodyXssExceptProfileMedia').statement[0].and_statement[0].statement[1].not_statement[0].statement[0].and_statement[0].statement[1].byte_match_statement[0].search_string = '/')), /may only change the mobile text-route paths/],
    ['the XSS block counting', withAfter((w) => (ruleNamed(w, 'BlockManagedBodyXssExceptProfileMedia').action = [{ count: [{}] }])), /may only change the mobile text-route paths/],
  ]
  for (const [label, plan, pattern] of cases) {
    const result = await classify(plan)
    assert.equal(result.ok, false, `${label} must be refused:\n${result.output}`)
    assert.match(result.output, pattern, label)
  }
  // The distribution and the client stay untouched in this step: any change to them follows the first-apply rules.
  const withDistribution = [...pathsPlan().filter((r) => r.address !== 'aws_cloudfront_distribution.app'), change('aws_cloudfront_distribution.app', ['update'], distributionBefore(), distributionAfter(), distributionUnknown())]
  const refused = await classify(withDistribution)
  assert.equal(refused.ok, false, refused.output)
})

test('the checker, Terraform, the edge recovery check and the app contract agree on the text paths', async () => {
  const checker = await read('./check-mobile-edge-plan.py')
  assert.ok(checker.includes(`MOBILE_TEXT_PATHS_REGEX = '${TEXT_PATHS}'`))
  assert.ok(checker.includes(`PREVIOUS_MOBILE_TEXT_PATHS_REGEX = '${PREVIOUS_TEXT_PATHS}'`))
  assert.ok(edge.includes(`regex_string = "${TEXT_PATHS}"`))
  const recovery = await read('./edge-recovery.sh')
  assert.ok(recovery.includes(`'${TEXT_PATHS}'`))
  const contract = await read('../../src/features/mobile-api/message-text-path-contract.test.ts')
  assert.ok(contract.includes(`regex_string = "${TEXT_PATHS}"`))
})

test('the deploy gives the web task the mobile client id the apply printed, in the form the app accepts', () => {
  const id = deploy.match(/^ {10}AWS_COGNITO_MOBILE_CLIENT_ID: ([A-Za-z0-9]+)\n/m)?.[1]
  assert.ok(id)
  // The runner's own format check, and the app's (mobileCognitoClientId): never the website client.
  assert.match(id, /^[a-z0-9]{10,128}$/)
  const appCheck = mobileClientSource.match(/value && \/(.+)\/\.test\(value\)/)?.[1]
  assert.ok(appCheck)
  assert.match(id, new RegExp(appCheck))
  assert.doesNotMatch(deploy, new RegExp(`AWS_COGNITO_CLIENT_ID: ${id}\\b`))
  assert.match(deploy, /--arg AWS_COGNITO_MOBILE_CLIENT_ID "\$AWS_COGNITO_MOBILE_CLIENT_ID"/)
  assert.match(deploy, /and \.name != "AWS_COGNITO_MOBILE_CLIENT_ID"/)
  assert.match(deploy, /\{"name":"AWS_COGNITO_MOBILE_CLIENT_ID","value":\$AWS_COGNITO_MOBILE_CLIENT_ID\}/)
})
