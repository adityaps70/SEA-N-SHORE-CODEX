// SEO round 1 (10): the Google Search Console connection and PageSpeed keys in free SSM SecureString parameters. Four
// start as the placeholder and the owner pastes them in the console; the token key is made inside AWS by the runner
// and is not a Terraform resource (its value never enters the state). The ECS execution role reads exactly the five;
// the web task gets the three OAuth values, the outbox worker all five, and both read the same token key.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const terraform = read('../../infra/aws/app/seo-google-secrets.tf')
const main = read('../../infra/aws/app/main.tf')
const socialEvents = read('../../infra/aws/app/social-events.tf')
const config = read('../../src/features/seo-dashboard/google-config.ts')
const connection = read('../../src/features/seo-dashboard/google-connection.ts')
const worker = read('./../workers/publish-outbox.ts')

/** The text of one top-level block, from its header to its closing brace at column 0. */
function block(source, header) {
  const start = source.indexOf(header + ' {\n')
  assert.ok(start >= 0, `${header} not found`)
  const end = source.indexOf('\n}\n', start)
  return source.slice(start, end + 2)
}

const OWNER_SET = {
  seo_google_oauth_client_id: 'oauth-client-id',
  seo_google_oauth_client_secret: 'oauth-client-secret',
  seo_google_pagespeed_api_key: 'pagespeed-api-key',
  seo_google_service_account_json: 'service-account-json',
}
const parameter = (name) => block(terraform, `resource "aws_ssm_parameter" "${name}"`)

test('the four owner-set parameters are free standard-tier SecureStrings on the AWS managed key, with the stack names', () => {
  assert.match(terraform, /seo_google_parameter_prefix = "\/\$\{var\.project_name\}\/\$\{var\.environment\}\/seo-google"/)
  assert.match(main, /variable "project_name" \{[^}]*default\s+= "sea-n-shore"/)
  assert.match(main, /variable "environment" \{[^}]*default\s+= "staging"/)
  for (const [name, suffix] of Object.entries(OWNER_SET)) {
    const text = parameter(name)
    assert.match(text, new RegExp(`name\\s+= "\\$\\{local\\.seo_google_parameter_prefix\\}/${suffix}"`), name)
    assert.match(text, /type\s+= "SecureString"/, name)
    assert.match(text, /tier\s+= "Standard"/, name)
    assert.match(text, /tags\s+= local\.common_tags/, name)
    assert.doesNotMatch(text, /key_id|Advanced|Intelligent/, name)
  }
  assert.equal((terraform.match(/resource "aws_ssm_parameter"/g) ?? []).length, 4)
})

test('they start as the app placeholder and Terraform never overwrites their value', () => {
  assert.match(terraform, /seo_google_ssm_placeholder\s+= "set-in-aws-console"/)
  assert.match(config, /export const SSM_PLACEHOLDER = 'set-in-aws-console'/)
  assert.match(config, /return trimmed && trimmed !== SSM_PLACEHOLDER \? trimmed : null/)
  for (const name of Object.keys(OWNER_SET)) {
    const text = parameter(name)
    assert.match(text, /value\s+= local\.seo_google_ssm_placeholder\n/, name)
    assert.match(text, /lifecycle \{\n\s+ignore_changes = \[value\]\n\s+\}/, name)
  }
  // Every secret the app reads goes through the placeholder check.
  for (const name of ['GOOGLE_SEO_OAUTH_CLIENT_ID', 'GOOGLE_SEO_OAUTH_CLIENT_SECRET']) {
    assert.match(connection, new RegExp(`configuredValue\\(env\\.${name}\\)`), name)
  }
  assert.match(connection, /const value = configuredValue\(secret\)/)
  assert.match(config, /pageSpeedKey: configuredValue\(env\.GOOGLE_PAGESPEED_API_KEY\)/)
  assert.match(config, /const text = configuredValue\(raw\)\n  if \(!text\) return null/)
})

test('the token key is not in Terraform (no value, no random_password, not an output value), only its name and ARN', () => {
  assert.doesNotMatch(terraform, /resource "aws_ssm_parameter" "seo_google_token_key"|random_password|value_wo/)
  assert.match(terraform, /seo_google_token_key_name\s+= "\$\{local\.seo_google_parameter_prefix\}\/token-key"/)
  assert.match(terraform, /seo_google_token_key_arn\s+= "arn:aws:ssm:\$\{var\.aws_region\}:\$\{data\.aws_caller_identity\.current\.account_id\}:parameter\$\{local\.seo_google_token_key_name\}"/)
  const output = block(terraform, 'output "seo_google_parameter_names"')
  assert.doesNotMatch(output, /\.value|\.insecure_value/)
})

test('the ECS execution role may read exactly the five parameters, and nothing else of SSM or KMS', () => {
  const policy = block(terraform, 'resource "aws_iam_role_policy" "ecs_execution_seo_google_parameters"')
  assert.match(policy, /name = "\$\{local\.name_prefix\}-seo-google-parameters"\n  role = aws_iam_role\.ecs_execution\.id/)
  assert.match(policy, /Action = \["ssm:GetParameters"\]/)
  const resources = /Resource = \[\n([\s\S]*?)\n\s+\]/.exec(policy)
  assert.ok(resources, 'Resource list')
  assert.deepEqual(resources[1].split(',').map((line) => line.trim()).sort(), [
    'aws_ssm_parameter.seo_google_oauth_client_id.arn',
    'aws_ssm_parameter.seo_google_oauth_client_secret.arn',
    'aws_ssm_parameter.seo_google_pagespeed_api_key.arn',
    'aws_ssm_parameter.seo_google_service_account_json.arn',
    'local.seo_google_token_key_arn',
  ])
  assert.equal((policy.match(/Sid/g) ?? []).length, 1)
  assert.doesNotMatch(terraform, /kms:|ssm:\*|"\*"|parameter\/\*|GetParametersByPath|PutParameter/)
})

test('the web task gets the three OAuth values, the outbox worker all five, from the same parameters', () => {
  const web = main.slice(main.indexOf('resource "aws_ecs_task_definition" "web"'), main.indexOf('resource "aws_ecs_service" "web"'))
  const webPairs = {
    GOOGLE_SEO_OAUTH_CLIENT_ID: 'aws_ssm_parameter\\.seo_google_oauth_client_id\\.arn',
    GOOGLE_SEO_OAUTH_CLIENT_SECRET: 'aws_ssm_parameter\\.seo_google_oauth_client_secret\\.arn',
    GOOGLE_SEO_TOKEN_KEY: 'local\\.seo_google_token_key_arn',
  }
  for (const [name, from] of Object.entries(webPairs)) {
    assert.match(web, new RegExp(`name\\s+= "${name}"\\n\\s+valueFrom = ${from}\\n`), name)
  }
  assert.doesNotMatch(web, /GOOGLE_PAGESPEED_API_KEY|GOOGLE_SEO_SERVICE_ACCOUNT_JSON/, 'the web task does not read them')
  assert.match(web, /depends_on = \[[^\]]*aws_iam_role_policy\.ecs_execution_seo_google_parameters,/)

  const outbox = block(socialEvents, 'resource "aws_ecs_task_definition" "outbox_worker"')
  const workerPairs = {
    ...webPairs,
    GOOGLE_PAGESPEED_API_KEY: 'aws_ssm_parameter\\.seo_google_pagespeed_api_key\\.arn',
    GOOGLE_SEO_SERVICE_ACCOUNT_JSON: 'aws_ssm_parameter\\.seo_google_service_account_json\\.arn',
  }
  for (const [name, from] of Object.entries(workerPairs)) {
    assert.match(outbox, new RegExp(`\\{ name = "${name}", valueFrom = ${from} \\}`), name)
  }
  assert.match(outbox, /depends_on = \[[^\]]*aws_iam_role_policy\.ecs_execution_seo_google_parameters,/)
  assert.doesNotMatch(block(socialEvents, 'resource "aws_ecs_task_definition" "notification_worker"'), /GOOGLE_/)

  // Where the app reads them: the OAuth trio in google-connection.ts (web routes and the worker refresh), the
  // PageSpeed key and service account in google-config.ts, used only by the worker's daily refresh.
  for (const name of Object.keys(webPairs)) assert.match(connection, new RegExp(`env\\.${name}\\b`), name)
  for (const name of ['GOOGLE_PAGESPEED_API_KEY', 'GOOGLE_SEO_SERVICE_ACCOUNT_JSON']) assert.match(config, new RegExp(`env\\.${name}\\b`), name)
  assert.match(worker, /runSeoSyncIfDue\(/)
})
