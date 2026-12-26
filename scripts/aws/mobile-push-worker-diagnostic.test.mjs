import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// App push go-live (owner, 25 Dec 2026): the worker diagnostic only reads. It prints the outbox worker's push lines
// and the setting names, never a secret value, and changes nothing in AWS.
const workflow = readFileSync('.github/workflows/aws-mobile-push-worker-diagnostic.yml', 'utf8')

test('runs only on its own file or by hand, with read-only AWS calls', () => {
  assert.match(workflow, /paths:\n\s+- \.github\/workflows\/aws-mobile-push-worker-diagnostic\.yml\n\s+workflow_dispatch:/)
  const awsCalls = [...workflow.matchAll(/\baws (\w+) ([\w-]+)/g)].map((match) => `${match[1]} ${match[2]}`)
  assert.deepEqual([...new Set(awsCalls)].sort(), ['ecs describe-services', 'ecs describe-task-definition', 'logs filter-log-events'])
  assert.doesNotMatch(workflow, /secretsmanager|get-secret-value|staging-apply/)
})

test('prints the switch value but only "set" for the secret id, and redacts emails and push tokens', () => {
  assert.match(workflow, /if \.name == "MOBILE_PUSH_ENABLED" then "=" \+ \.value else "=set" end/)
  assert.match(workflow, /\[redacted-email\]/)
  assert.match(workflow, /\[push-token\]/)
  // All four push labels, each one line "[label] <JSON>" (src/features/mobile-push/log-line.ts); the counts, receipt
  // errors included, come from the shared jq file the worker test also runs.
  assert.match(workflow, /--filter-pattern '\?"\[mobile_push_sweep\]" \?"\[mobile_push_sweep_error\]" \?"\[mobile_push_receipts\]" \?"\[mobile_push_receipts_error\]"'/)
  assert.match(workflow, /jq -r -f scripts\/aws\/mobile-push-worker-lines\.jq \/tmp\/events\.json/)
  assert.match(workflow, /uses: actions\/checkout@/)
})
