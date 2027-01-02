import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

// Owner (2 Jan 2027): watch the web logs for Founding Member checkout errors on the day the plan is switched on.
// Read-only, armed by an owner-merged guard, and the log carries labels, class names, counts and times only.
const actionPath = 'scripts/aws/founding-member-log-watch-action.txt'
const workflowPath = '.github/workflows/aws-founding-member-log-watch.yml'
const scriptPath = 'scripts/aws/founding-member-log-watch.sh'
const read = (path) => readFileSync(path, 'utf8')

const ALLOWED_AWS = new Set(['ecs describe-services', 'ecs describe-task-definition', 'logs filter-log-events', 'sts assume-role-with-web-identity'])

test('the watch is armed by an owner-merged guard and waits for staging-apply', () => {
  const action = read(actionPath).trim().split(' ')[0]
  assert.ok(['plan', 'watch-once'].includes(action), `Unexpected log watch action: ${action}`)
  const workflow = read(workflowPath)
  assert.match(workflow, /^name: AWS Founding Member Log Watch\n/)
  assert.match(workflow, /bash scripts\/aws\/arm-commit-guard\.sh/)
  assert.match(workflow, /GUARD_FILE: scripts\/aws\/founding-member-log-watch-action\.txt/)
  assert.match(workflow, /environment: staging-apply\n/)
  assert.match(workflow, /plan\|discover\) echo "approval=false"/)
  assert.match(workflow, /node --test scripts\/aws\/founding-member-log-watch\.test\.mjs/)
  assert.doesNotMatch(workflow, /secrets\./)
})

test('the script calls only read-only AWS commands', () => {
  const script = read(scriptPath)
  const calls = [...script.matchAll(/\baws\s+([a-z0-9-]+)\s+([a-z0-9-]+)/g)].map((m) => `${m[1]} ${m[2]}`)
  assert.ok(calls.length >= 4)
  for (const call of calls) assert.ok(ALLOWED_AWS.has(call), `Not read-only: aws ${call}`)
})

function run(action, events) {
  const dir = mkdtempSync(join(tmpdir(), 'fmlw-'))
  const bin = join(dir, 'bin')
  spawnSync('mkdir', ['-p', bin, join(dir, 'scripts/aws')])
  writeFileSync(join(dir, actionPath), `${action}\n`)
  writeFileSync(join(dir, 'events.json'), JSON.stringify({ events }))
  writeFileSync(join(bin, 'aws'), `#!/usr/bin/env bash
case "$1 $2" in
  "ecs describe-services") echo '{"services":[{"deployments":[{"status":"PRIMARY","createdAt":"2027-01-02T11:20:00Z"}]}]}' ;;
  "ecs describe-task-definition") echo '{"containerDefinitions":[{"name":"web","logConfiguration":{"options":{"awslogs-group":"/ecs/web"}}}]}' ;;
  "logs filter-log-events") cat "${dir}/events.json" ;;
  "sts assume-role-with-web-identity") echo '{"AccessKeyId":"AKIAFAKE","SecretAccessKey":"sekret-value","SessionToken":"session-value"}' ;;
  *) echo "unexpected aws $*" >&2; exit 9 ;;
esac
`)
  writeFileSync(join(bin, 'curl'), '#!/usr/bin/env bash\necho \'{"value":"oidc-token-value"}\'\n')
  chmodSync(join(bin, 'aws'), 0o755)
  chmodSync(join(bin, 'curl'), 0o755)
  const end = new Date(Date.now() + 30_000).toISOString().replace(/\.\d+Z$/, 'Z')
  return spawnSync('bash', [join(process.cwd(), scriptPath)], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      PATH: `${bin}:${process.env.PATH}`, AWS_REGION: 'ap-south-1', ECS_CLUSTER: 'c', ECS_SERVICE: 's',
      ECS_TASK_DEFINITION: 't', ECS_CONTAINER_NAME: 'web', AWS_ROLE_TO_ASSUME: 'arn:aws:iam::1:role/r',
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.example/x?a=1', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token-value',
      WATCH_INTERVAL_SECONDS: '60', WATCH_END_UTC: end,
    },
  })
}

test('plan reads nothing', () => {
  const result = run('plan', [])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /FM_LOG_WATCH_PLAN_ONLY_NO_READ/)
  assert.doesNotMatch(result.stdout, /FM_LOG_WATCH_START/)
})

test('watch-once prints labels, class names, counts and times, never message text, IDs, emails or credentials', () => {
  const t = Date.parse('2027-01-02T12:00:00Z')
  const result = run('watch-once 0123456789abcdef0123456789abcdef01234567', [
    { timestamp: t, message: "founding_member_checkout_start_failed { name: 'FoundingMemberOrderOpenError' } asha@example.com 6f1c2d4e-1111" },
    { timestamp: t + 60_000, message: 'founding_member_checkout_start_failed {"name":"TypeError"}' },
    { timestamp: t + 120_000, message: "founding_member_checkout_start_failed { name: 'FoundingMemberOrderOpenError' }" },
    { timestamp: t + 180_000, message: "cashfree_webhook_failed { message: 'order CF_ORDER_998877 for Asha Rao' }" },
    { timestamp: t + 240_000, message: '[database_query_failed] select * from profiles where id = $1' },
    { timestamp: t + 300_000, message: 'GET /pricing 200 ok' },
  ])
  assert.equal(result.status, 0, result.stderr)
  const out = result.stdout
  assert.match(out, /FM_LOG_WATCH_COUNT label=founding_member_checkout_start_failed class=FoundingMemberOrderOpenError count=2 first=2027-01-02T12:00:00Z last=2027-01-02T12:02:00Z/)
  assert.match(out, /FM_LOG_WATCH_COUNT label=founding_member_checkout_start_failed class=TypeError count=1/)
  assert.match(out, /FM_LOG_WATCH_COUNT label=cashfree_webhook_failed class=- count=1/)
  assert.match(out, /FM_LOG_WATCH_COUNT label=database_query_failed class=- count=1/)
  assert.match(out, /labelled_errors=5/)
  assert.match(out, /::warning::FM_LOG_WATCH_NEW label=founding_member_checkout_start_failed/)
  assert.match(out, /FM_LOG_WATCH_COMPLETE cycles=1/)
  assert.doesNotMatch(out + result.stderr, /example\.com|asha|Asha|6f1c2d4e|CF_ORDER|profiles|sekret|session-value|AKIAFAKE|oidc-token|request-token/)
})
