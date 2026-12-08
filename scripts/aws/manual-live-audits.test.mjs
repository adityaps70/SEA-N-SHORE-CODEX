import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

// 8 Dec: these live read-only audits run only when started by hand, so a bulk workflow edit never fires them.
for (const name of ['aws-independence-readiness', 'aws-social-event-parity']) {
  test(`${name} runs only on workflow_dispatch`, async () => {
    const workflow = await readFile(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8')
    const on = workflow.match(/^on:\n((?:[ #].*\n|\n)*?)(?=^\S)/m)?.[1] ?? ''
    assert.match(on, /^ {2}workflow_dispatch:/m)
    assert.doesNotMatch(on, /^ {2}(push|pull_request|schedule|workflow_run):/m)
  })
}

test('the readiness audit expects the Terraform backup retention (14 days)', async () => {
  const script = await readFile(new URL('./audit-independence-readiness.sh', import.meta.url), 'utf8')
  const tf = await readFile(new URL('../../infra/aws/app/database.tf', import.meta.url), 'utf8')
  const days = tf.match(/backup_retention_period\s*=\s*(\d+)/)[1]
  assert.match(script, new RegExp(`test "\\$LIVE_RETENTION" -eq ${days}\\n`))
})
