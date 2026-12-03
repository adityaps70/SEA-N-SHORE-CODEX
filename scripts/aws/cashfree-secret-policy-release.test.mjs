// Round 2 live test (3 Dec): the outbox worker runs the hourly billing sweep, which needs the Cashfree keys to raise
// merchant-mode charges. Its role must read exactly the owner-created Cashfree secret, released by a guarded runner.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { guardAction } from './guard-value.mjs'

const SECRET_PATTERN = 'arn:aws:secretsmanager:ap-south-1:310356785722:secret:sea-n-shore/staging/cashfree*'

const resourceBlock = (terraform, name) => {
  const start = terraform.indexOf(`resource "aws_iam_role_policy" "${name}" {`)
  assert.ok(start >= 0, `missing ${name}`)
  const end = terraform.indexOf('\n}\n', start)
  return terraform.slice(start, end + 2)
}

test('Cashfree secret policies are read-only and scoped to the web task and outbox worker roles', async () => {
  const terraform = await readFile(new URL('../../infra/aws/app/payments.tf', import.meta.url), 'utf8')
  assert.ok(terraform.includes(`cashfree_secret_arn_pattern = "${SECRET_PATTERN}"`), 'policies must be scoped to the Cashfree secret only')
  const roles = { ecs_task_cashfree_secret: 'ecs_task', outbox_worker_cashfree_secret: 'outbox_worker' }
  for (const [name, role] of Object.entries(roles)) {
    const block = resourceBlock(terraform, name)
    assert.match(block, new RegExp(`role = aws_iam_role\\.${role}\\.id`))
    assert.match(block, /Sid\s+= "ReadCashfreePaymentKeys"/)
    assert.match(block, /Effect\s+= "Allow"/)
    assert.match(block, /Action\s+= \["secretsmanager:GetSecretValue"\]/)
    assert.match(block, /Resource = local\.cashfree_secret_arn_pattern/)
  }
  assert.equal((terraform.match(/resource "aws_iam_role_policy"/g) ?? []).length, 2)
  assert.doesNotMatch(terraform, /secretsmanager:\*|PutSecretValue|DeleteSecret|aws_secretsmanager_secret_version|"\*"/)
  // The worker's own task role must not gain anything else from this file.
  const worker = await readFile(new URL('../../infra/aws/app/social-events.tf', import.meta.url), 'utf8')
  assert.doesNotMatch(worker, /cashfree/i)
})

test('Cashfree secret IAM has a guarded two-resource Terraform release path', async () => {
  const scriptUrl = new URL('./cashfree-secret-policy.sh', import.meta.url)
  const actionUrl = new URL('./cashfree-secret-policy-action.txt', import.meta.url)
  const workflowUrl = new URL('../../.github/workflows/aws-cashfree-secret-policy.yml', import.meta.url)

  assert.equal(existsSync(scriptUrl), true, 'missing Cashfree secret IAM runner')
  assert.equal(existsSync(actionUrl), true, 'missing Cashfree secret IAM action guard')
  assert.equal(existsSync(workflowUrl), true, 'missing Cashfree secret IAM workflow')
  assert.ok(['plan', 'apply-once'].includes(guardAction(await readFile(actionUrl, 'utf8'))), 'action guard must be plan or apply-once')

  const script = await readFile(scriptUrl, 'utf8')
  assert.match(script, /EXPECTED_ACCOUNT="310356785722"/)
  assert.match(script, /STATE_BUCKET="sea-n-shore-310356785722-ap-south-1-tfstate"/)
  assert.match(script, /WEB_RESOURCE="aws_iam_role_policy\.ecs_task_cashfree_secret"/)
  assert.match(script, /OUTBOX_RESOURCE="aws_iam_role_policy\.outbox_worker_cashfree_secret"/)
  assert.match(script, /OUTBOX_ROLE="sea-n-shore-staging-outbox-worker"/)
  assert.match(script, /POLICY_NAME="sea-n-shore-staging-cashfree-secret-runtime"/)
  assert.ok(script.includes(`SECRET_ARN_PATTERN="${SECRET_PATTERN}"`))
  assert.match(script, /plan\|apply-once/)
  assert.match(script, /source scripts\/aws\/bootstrap-terraform-lock\.sh/)
  assert.match(script, /terraform_plan_bounded [^\n]+ plan /)
  assert.match(script, /-target="\$WEB_RESOURCE" -target="\$OUTBOX_RESOURCE"/)
  // Only the outbox policy may be created; the web policy may at most be updated in place; nothing is destroyed.
  assert.match(script, /\.address == \$outbox and \(\.change\.actions == \["create"\] or \.change\.actions == \["update"\]\)/)
  assert.match(script, /\.address == \$web and \.change\.actions == \["update"\]/)
  assert.doesNotMatch(script, /"delete"/)
  assert.match(script, /terraform -chdir="\$APP_DIR" apply [^\n]+"\$WORK_DIR\/before\.tfplan"/)
  assert.match(script, /branch-head\.sh refs\/heads\/feat\/aws-native-phase-0-1/)
  assert.match(script, /CASHFREE_SECRET_POLICY_PLAN_ONLY_NO_APPLY/)
  assert.match(script, /CASHFREE_SECRET_POLICY_ALREADY_APPLIED=true/)
  assert.match(script, /CASHFREE_SECRET_POLICY_APPLY_VERIFIED=true/)
  assert.doesNotMatch(script, /get-secret-value/)
  assert.doesNotMatch(script, /aws\s+iam\s+put-role-policy/)

  const workflow = await readFile(workflowUrl, 'utf8')
  assert.match(workflow, /name: AWS Cashfree Secret Policy/)
  assert.match(workflow, /branches:\s*\n\s*- feat\/aws-native-phase-0-1/)
  assert.match(workflow, /- infra\/aws\/app\/payments\.tf\n/)
  assert.doesNotMatch(workflow.split('\njobs:')[0], /- infra\/aws\/app\/main\.tf\n/)
  assert.match(workflow, /GUARD_FILE: scripts\/aws\/cashfree-secret-policy-action\.txt/)
  assert.match(workflow, /bash scripts\/aws\/arm-commit-guard\.sh/)
  assert.match(workflow, /environment: staging-apply/)
  assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
  assert.match(workflow, /role-to-assume: \$\{\{ vars\.AWS_ROLE_TO_ASSUME \}\}/)
  assert.match(workflow, /aws ssm send-command/)
  assert.match(workflow, /CASHFREE_SECRET_POLICY_EXPECTED_SHA/)
  assert.match(workflow, /bash scripts\/aws\/cashfree-secret-policy\.sh/)
  assert.match(workflow, /group: sea-n-shore-cashfree-secret-policy/)
})
