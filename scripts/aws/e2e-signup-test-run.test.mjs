// Sign-up protection (owner, 1 Dec): the staging E2Es that sign up through the public UI send the secret
// x-sns-test-run header (GitHub Actions secret SIGNUP_TEST_RUN_KEY) from their sign-up browser context, to the site's
// own origin only, and only when the workflow passes the secret. The key is never printed.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { sendSignupTestRunHeader, TEST_RUN_HEADER } from './e2e-signup-test-run.mjs'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const helper = read('./e2e-signup-test-run.mjs')
const RUNS = {
  onboarding: { workflow: 'aws-onboarding-e2e.yml', signupSteps: 1 },
  realtime: { workflow: 'aws-realtime-e2e.yml', signupSteps: 2 },
  events: { workflow: 'aws-events-e2e.yml', signupSteps: 1 },
  'organization-hiring': { workflow: 'aws-organization-hiring-e2e.yml', signupSteps: 1 },
  'learning-assignment-review': { workflow: 'aws-learning-assignment-review-e2e.yml', signupSteps: 1 },
}

function fakeContext() {
  const routes = []
  return { routes, route: async (matcher, handler) => { routes.push({ matcher, handler }) } }
}

function fakeRoute(url, headers = { accept: 'text/html' }) {
  const continued = []
  return { continued, request: () => ({ url: () => url, headers: () => ({ ...headers }) }), continue: async (options) => { continued.push(options) } }
}

test('the header matches the app and is added only to same-origin requests', async () => {
  assert.equal(TEST_RUN_HEADER, 'x-sns-test-run')
  assert.match(read('../../src/features/auth/signup-gate.ts'), /export const TEST_RUN_HEADER = 'x-sns-test-run'/)
  const context = fakeContext()
  assert.equal(await sendSignupTestRunHeader(context, 'https://seanshore.in', '  ci-test-run-key-0123456789  '), true)
  assert.equal(context.routes.length, 1)
  const { matcher, handler } = context.routes[0]
  assert.equal(matcher(new URL('https://seanshore.in/auth/sign-up')), true)
  assert.equal(matcher(new URL('https://seanshore.in/_next/static/chunk.js')), true)
  for (const other of ['https://challenges.cloudflare.com/turnstile/v0/api.js', 'https://seanshore.net/', 'http://seanshore.in/', 'https://media.seanshore.in/x', 'https://seanshore.in.evil.test/']) {
    assert.equal(matcher(new URL(other)), false, other)
  }
  const route = fakeRoute('https://seanshore.in/auth/sign-up')
  await handler(route)
  assert.deepEqual(route.continued, [{ headers: { accept: 'text/html', 'x-sns-test-run': 'ci-test-run-key-0123456789' } }])
})

test('without the secret nothing is routed or sent', async () => {
  for (const key of [undefined, '', '   ']) {
    const context = fakeContext()
    assert.equal(await sendSignupTestRunHeader(context, 'https://seanshore.in', key), false)
    assert.equal(context.routes.length, 0)
  }
  assert.match(helper, /key = process\.env\.SIGNUP_TEST_RUN_KEY\)/)
  assert.doesNotMatch(helper, /console\.|process\.stdout|process\.stderr/)
})

test('each sign-up browser context sends it, and no script prints the key', () => {
  for (const name of Object.keys(RUNS)) {
    const script = read(`./${name}-staging-e2e.mjs`)
    assert.match(script, /^import \{ sendSignupTestRunHeader \} from '\.\/e2e-signup-test-run\.mjs'$/m, name)
    assert.match(script, /async function signUp\(user\) \{\n  const context = await browser\.newContext\(\)\n(  \/\/.*\n)?  await sendSignupTestRunHeader\(context, siteUrl\)\n/, name)
    assert.equal((script.match(/sendSignupTestRunHeader\(/g) ?? []).length, 1, name)
    // The key is read only inside the helper, so no script can log it.
    assert.doesNotMatch(script, /process\.env\.SIGNUP_TEST_RUN_KEY|'x-sns-test-run'|extraHTTPHeaders/, name)
  }
})

test('each workflow passes the GitHub secret to its sign-up steps only, and never echoes it', () => {
  for (const [name, { workflow: file, signupSteps }] of Object.entries(RUNS)) {
    const workflow = read(`../../.github/workflows/${file}`)
    const lines = workflow.split('\n')
    const uses = lines.flatMap((line, index) => (line.includes('SIGNUP_TEST_RUN_KEY') ? [index] : []))
    assert.equal(uses.length, signupSteps, file)
    for (const index of uses) {
      assert.match(lines[index], /^          SIGNUP_TEST_RUN_KEY: \$\{\{ secrets\.SIGNUP_TEST_RUN_KEY \}\}$/, file)
      // The step it belongs to runs the signup phase of this E2E and nothing else.
      const end = lines.findIndex((line, at) => at > index && /^      - /.test(line))
      const step = lines.slice(lines.slice(0, index).findLastIndex((line) => /^      - name: /.test(line)), end === -1 ? undefined : end).join('\n')
      assert.match(step, new RegExp(`(E2E_PHASE=signup node|E2E_PHASE: signup\\n[\\s\\S]*run: node) scripts/aws/${name}-staging-e2e\\.mjs`), `${file}: ${step}`)
    }
    assert.doesNotMatch(workflow, /echo[^\n]*SIGNUP_TEST_RUN_KEY|GITHUB_ENV[^\n]*SIGNUP_TEST_RUN_KEY/, file)
    assert.match(workflow, /^      - scripts\/aws\/e2e-signup-test-run\.mjs$/m, `${file}: the helper triggers the run`)
  }
})
