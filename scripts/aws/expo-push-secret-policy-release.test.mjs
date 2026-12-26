// App push notifications (owner, 25 Dec 2026): the outbox worker sends the app pushes through Expo with the access
// token the owner stored as "sea-n-shore/expo-push". Only its role may read exactly that secret, released by a guarded
// runner; the web task never sends, so it gets nothing.
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { guardAction } from './guard-value.mjs'

const SECRET_PATTERN = 'arn:aws:secretsmanager:ap-south-1:310356785722:secret:sea-n-shore/expo-push*'

test('the Expo push secret policy is read-only and only on the outbox worker role', async () => {
  const terraform = await readFile(new URL('../../infra/aws/app/expo-push.tf', import.meta.url), 'utf8')
  assert.ok(terraform.includes(`expo_push_secret_arn_pattern = "${SECRET_PATTERN}"`), 'the policy must be scoped to the Expo push secret only')
  assert.equal((terraform.match(/resource "aws_iam_role_policy"/g) ?? []).length, 1)
  assert.equal((terraform.match(/^resource /gm) ?? []).length, 1, 'expo-push.tf holds the one policy and nothing else')
  const start = terraform.indexOf('resource "aws_iam_role_policy" "outbox_worker_expo_push_secret" {')
  assert.ok(start >= 0, 'missing outbox_worker_expo_push_secret')
  const block = terraform.slice(start)
  assert.match(block, /name = "\$\{local\.name_prefix\}-expo-push-secret-runtime"/)
  assert.match(block, /role = aws_iam_role\.outbox_worker\.id/)
  assert.match(block, /Sid\s+= "ReadExpoPushAccessToken"/)
  assert.match(block, /Effect\s+= "Allow"/)
  assert.match(block, /Action\s+= \["secretsmanager:GetSecretValue"\]/)
  assert.match(block, /Resource = local\.expo_push_secret_arn_pattern/)
  assert.doesNotMatch(terraform, /aws_iam_role\.ecs_task|secretsmanager:\*|PutSecretValue|DeleteSecret|aws_secretsmanager_secret|kms:|"\*"/)

  // No other Terraform file grants (or names) the Expo secret.
  const appDir = new URL('../../infra/aws/app/', import.meta.url)
  for (const file of readdirSync(appDir).filter((name) => name.endsWith('.tf') && name !== 'expo-push.tf')) {
    assert.doesNotMatch(await readFile(new URL(file, appDir), 'utf8'), /expo-push|expo_push/i, `${file} must not touch the Expo push secret`)
  }
})

test('the Expo push secret IAM has a guarded one-resource Terraform release path', async () => {
  const scriptUrl = new URL('./expo-push-secret-policy.sh', import.meta.url)
  const actionUrl = new URL('./expo-push-secret-policy-action.txt', import.meta.url)
  const workflowUrl = new URL('../../.github/workflows/aws-expo-push-secret-policy.yml', import.meta.url)

  assert.equal(existsSync(scriptUrl), true, 'missing Expo push secret IAM runner')
  assert.equal(existsSync(actionUrl), true, 'missing Expo push secret IAM action guard')
  assert.equal(existsSync(workflowUrl), true, 'missing Expo push secret IAM workflow')
  assert.ok(['plan', 'apply-once'].includes(guardAction(await readFile(actionUrl, 'utf8'))), 'action guard must be plan or apply-once')

  const script = await readFile(scriptUrl, 'utf8')
  assert.match(script, /EXPECTED_ACCOUNT="310356785722"/)
  assert.match(script, /STATE_BUCKET="sea-n-shore-310356785722-ap-south-1-tfstate"/)
  assert.match(script, /OUTBOX_RESOURCE="aws_iam_role_policy\.outbox_worker_expo_push_secret"/)
  assert.match(script, /OUTBOX_ROLE="sea-n-shore-staging-outbox-worker"/)
  assert.match(script, /POLICY_NAME="sea-n-shore-staging-expo-push-secret-runtime"/)
  assert.ok(script.includes(`SECRET_ARN_PATTERN="${SECRET_PATTERN}"`))
  assert.match(script, /plan\|apply-once/)
  assert.match(script, /source scripts\/aws\/bootstrap-terraform-lock\.sh/)
  assert.match(script, /terraform_plan_bounded [^\n]+ plan /)
  assert.match(script, /-target="\$OUTBOX_RESOURCE" \\\n/)
  assert.equal((script.match(/-target=/g) ?? []).length, 1, 'one target only')
  // Only the outbox policy may be created or updated in place; nothing is destroyed; the web role holds nothing.
  assert.match(script, /\.address == \$outbox and \(\.change\.actions == \["create"\] or \.change\.actions == \["update"\]\)/)
  assert.match(script, /\[\[ "\$CHANGE_COUNT" -le 1 \]\]/)
  assert.doesNotMatch(script, /"delete"/)
  assert.match(script, /The web task role unexpectedly holds the Expo push policy/)
  assert.match(script, /terraform -chdir="\$APP_DIR" apply [^\n]+"\$WORK_DIR\/before\.tfplan"/)
  assert.match(script, /branch-head\.sh refs\/heads\/feat\/aws-native-phase-0-1/)
  assert.match(script, /EXPO_PUSH_SECRET_POLICY_PLAN_ONLY_NO_APPLY/)
  assert.match(script, /EXPO_PUSH_SECRET_POLICY_ALREADY_APPLIED=true/)
  assert.match(script, /EXPO_PUSH_SECRET_POLICY_APPLY_VERIFIED=true/)
  assert.doesNotMatch(script, /get-secret-value|describe-secret/)
  assert.doesNotMatch(script, /aws\s+iam\s+put-role-policy/)

  const workflow = await readFile(workflowUrl, 'utf8')
  assert.match(workflow, /name: AWS Expo Push Secret Policy/)
  assert.match(workflow, /branches:\s*\n\s*- feat\/aws-native-phase-0-1/)
  assert.match(workflow, /- infra\/aws\/app\/expo-push\.tf\n/)
  assert.doesNotMatch(workflow.split('\njobs:')[0], /- infra\/aws\/app\/main\.tf\n/)
  assert.match(workflow, /GUARD_FILE: scripts\/aws\/expo-push-secret-policy-action\.txt/)
  assert.match(workflow, /bash scripts\/aws\/arm-commit-guard\.sh/)
  assert.match(workflow, /environment: staging-apply/)
  assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
  assert.match(workflow, /role-to-assume: \$\{\{ vars\.AWS_ROLE_TO_ASSUME \}\}/)
  assert.match(workflow, /aws ssm send-command/)
  assert.match(workflow, /EXPO_PUSH_SECRET_POLICY_EXPECTED_SHA/)
  assert.match(workflow, /bash scripts\/aws\/expo-push-secret-policy\.sh/)
  assert.match(workflow, /group: sea-n-shore-expo-push-secret-policy/)
  assert.doesNotMatch(workflow, /cashfree|payment/i)
})
