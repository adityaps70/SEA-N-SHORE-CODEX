import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

// App push go-live (owner, 25 Dec 2026): the worker diagnostic only reads. It prints the outbox worker's push lines
// and the setting names, never a secret value, and changes nothing in AWS. The GitHub deploy role may read only the
// web task's logs, so the worker's log lines are read on the bootstrap host through SSM (26 Dec 2026).
const workflow = readFileSync('.github/workflows/aws-mobile-push-worker-diagnostic.yml', 'utf8')
const hostScript = readFileSync('scripts/aws/mobile-push-worker-diagnostic.sh', 'utf8')

function awsCalls(text) {
  return [...new Set([...text.matchAll(/\baws (\w+) ([\w-]+)/g)].map((match) => `${match[1]} ${match[2]}`))].sort()
}

test('runs only on its own file or by hand, on the deploy branch, with read-only AWS calls', () => {
  assert.match(workflow, /paths:\n\s+- \.github\/workflows\/aws-mobile-push-worker-diagnostic\.yml\n\s+workflow_dispatch:/)
  assert.match(workflow, /if: github\.ref == 'refs\/heads\/feat\/aws-native-phase-0-1'/)
  assert.deepEqual(awsCalls(workflow), [
    'ec2 describe-instances',
    'ecs describe-services',
    'ecs describe-task-definition',
    'ssm get-command-invocation',
    'ssm send-command',
  ])
  assert.deepEqual(awsCalls(hostScript), ['logs filter-log-events'])
  for (const text of [workflow, hostScript]) {
    assert.doesNotMatch(text, /secretsmanager|get-secret-value|staging-apply|update-service|register-task-definition/)
  }
})

test('the log read runs on the bootstrap host only, from the exact commit, for the outbox worker log group only', () => {
  assert.match(workflow, /Name=tag:Name,Values=sea-n-shore-bootstrap/)
  assert.match(workflow, /\[\[ "\$COUNT" -eq 1 \]\]/)
  assert.match(workflow, /--document-name AWS-RunShellScript/)
  assert.match(workflow, /ci-checkout\.sh" publish "\$TRIGGER_SHA"/)
  assert.match(workflow, /\{host_checkout\('\$WORK_DIR', sha\)\}/)
  assert.match(workflow, /bash scripts\/aws\/mobile-push-worker-diagnostic\.sh/)
  assert.match(workflow, /ci-checkout\.sh" cleanup/)
  // Nothing from a workflow input reaches the host command: the log group is fixed and the start time is digits.
  assert.doesNotMatch(workflow, /inputs\./)
  assert.match(workflow, /export MOBILE_PUSH_LOG_GROUP=\/ecs\/sea-n-shore-staging\/outbox-worker/)
  assert.match(workflow, /export MOBILE_PUSH_START_MS=\{int\(start_ms\)\}/)
  assert.match(workflow, /grep -qx 'MOBILE_PUSH_WORKER_DIAGNOSTIC_COMPLETE=true'/)
  assert.match(hostScript, /\[\[ "\$LOG_GROUP" == "\/ecs\/sea-n-shore-staging\/outbox-worker" \]\]/)
})

test('prints the switch value but only "set" for the secret id, and redacts emails and push tokens', () => {
  assert.match(workflow, /if \.name == "MOBILE_PUSH_ENABLED" then "=" \+ \.value else "=set" end/)
  assert.match(hostScript, /\[redacted-email\]/)
  assert.match(hostScript, /\[push-token\]/)
  // All four push labels, each one line "[label] <JSON>" (src/features/mobile-push/log-line.ts); the counts, receipt
  // errors included, come from the shared jq file the worker test also runs.
  assert.match(hostScript, /--filter-pattern '\?"\[mobile_push_sweep\]" \?"\[mobile_push_sweep_error\]" \?"\[mobile_push_receipts\]" \?"\[mobile_push_receipts_error\]"'/)
  assert.match(hostScript, /jq -r -f scripts\/aws\/mobile-push-worker-lines\.jq "\$EVENTS"/)
  assert.match(workflow, /uses: actions\/checkout@/)
})

function runHostScript(events, env) {
  const dir = mkdtempSync(join(tmpdir(), 'push-diagnostic-'))
  try {
    writeFileSync(join(dir, 'events.json'), JSON.stringify({ events }))
    writeFileSync(join(dir, 'aws'), `#!/usr/bin/env bash\necho "$*" >> "${dir}/calls"\ncat "${dir}/events.json"\n`)
    chmodSync(join(dir, 'aws'), 0o755)
    const result = spawnSync('bash', ['scripts/aws/mobile-push-worker-diagnostic.sh'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ...env },
    })
    let calls = ''
    try {
      calls = readFileSync(join(dir, 'calls'), 'utf8')
    } catch {}
    return { ...result, calls }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('the host script counts a refused send and a receipt error, and redacts what it prints', () => {
  execFileSync('jq', ['--version'])
  const at = Date.UTC(2026, 11, 26, 8, 0, 0)
  const events = [
    { timestamp: at, message: '[mobile_push_sweep] {"enabled":true,"sent":0}' },
    { timestamp: at + 1, message: '[mobile_push_sweep] {"enabled":true,"sent":0,"error":{"status":401,"code":"UNAUTHORIZED"}}' },
    { timestamp: at + 2, message: '[mobile_push_receipts] {"checked":1,"errors":[{"code":"InvalidCredentials"}]}' },
    { timestamp: at + 3, message: '[mobile_push_sweep] {"enabled":true,"to":"ExponentPushToken[abc123]","member":"a@b.co"}' },
  ]
  const result = runHostScript(events, {
    MOBILE_PUSH_LOG_GROUP: '/ecs/sea-n-shore-staging/outbox-worker',
    MOBILE_PUSH_START_MS: String(at),
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.calls, /^logs filter-log-events --region ap-south-1 --log-group-name \/ecs\/sea-n-shore-staging\/outbox-worker --start-time \d{13} /)
  assert.match(result.stdout, /^PUSH_LINES=4$/m)
  assert.match(result.stdout, /^PUSH_REFUSED_SEND_LINES=1$/m)
  assert.match(result.stdout, /^PUSH_RECEIPT_ERROR_LINES=1$/m)
  assert.match(result.stdout, /^PUSH_ERROR_LINES=2$/m)
  assert.match(result.stdout, /\[push-token\]/)
  assert.match(result.stdout, /\[redacted-email\]/)
  assert.doesNotMatch(result.stdout, /abc123|a@b\.co/)
  assert.match(result.stdout, /^MOBILE_PUSH_WORKER_DIAGNOSTIC_COMPLETE=true$/m)
})

test('the host script refuses any other log group or a malformed start time, before calling AWS', () => {
  for (const env of [
    { MOBILE_PUSH_LOG_GROUP: '/ecs/sea-n-shore-staging/web', MOBILE_PUSH_START_MS: '1798272000000' },
    { MOBILE_PUSH_LOG_GROUP: '/ecs/sea-n-shore-staging/outbox-worker', MOBILE_PUSH_START_MS: '1; rm -rf /' },
  ]) {
    const result = runHostScript([], env)
    assert.notEqual(result.status, 0)
    assert.equal(result.calls, '')
  }
})
