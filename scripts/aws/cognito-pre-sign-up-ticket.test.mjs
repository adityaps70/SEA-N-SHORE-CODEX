// Sign-up protection (owner, 1 Dec): the PreSignUp Lambda checks the app's signed sign-up ticket for self-service
// email sign-ups (PreSignUp_SignUp) only. "report" logs the result and never refuses; "enforce" refuses a missing or
// invalid ticket, or any sign-up while the key cannot be read. Google and AdminCreateUser are never touched. The
// ticket format and HMAC string are the app's (src/features/auth/signup-gate.ts).
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { register } from 'node:module'
import test from 'node:test'

// The Lambda runtime provides the AWS SDK; the stubs keep this test free of npm dependencies.
const cognitoStub = 'data:text/javascript,' + encodeURIComponent(
  'export class CognitoIdentityProviderClient { async send() { return { Users: [] } } } export class ListUsersCommand { constructor(input) { this.input = input } } export class AdminLinkProviderForUserCommand { constructor(input) { this.input = input } }',
)
const ssmStub = 'data:text/javascript,' + encodeURIComponent(
  'export class SSMClient { async send() { throw new Error("tests inject readParameter") } } export class GetParameterCommand { constructor(input) { this.input = input } }',
)
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(specifier, context, next) {
  if (specifier === '@aws-sdk/client-cognito-identity-provider') return { url: ${JSON.stringify(cognitoStub)}, shortCircuit: true }
  if (specifier === '@aws-sdk/client-ssm') return { url: ${JSON.stringify(ssmStub)}, shortCircuit: true }
  return next(specifier, context)
}`))

const lambda = await import('../../infra/aws/app/lambda/cognito-pre-sign-up-link.mjs')
const lambdaSource = await readFile(new URL('../../infra/aws/app/lambda/cognito-pre-sign-up-link.mjs', import.meta.url), 'utf8')
const appSource = await readFile(new URL('../../src/features/auth/signup-gate.ts', import.meta.url), 'utf8')

const KEY = 'k'.repeat(20) + '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJ'
const NOW = 1_800_000_000_000
const EMAIL = 'Captain.Ahab@Mariners.in'
const PARAMETER = '/sea-n-shore/staging/signup/ticket-key'

// An independent implementation of the app's issueSignupTicket.
function ticketFor(email, expiresAt, key = KEY) {
  const mac = createHmac('sha256', key).update(`sns-signup-ticket|v1|${email.trim().toLowerCase()}|${expiresAt}`).digest('hex')
  return `v1.${expiresAt}.${mac}`
}

function signUpEvent(email, ticket) {
  return {
    triggerSource: 'PreSignUp_SignUp',
    userPoolId: 'ap-south-1_example',
    userName: '11111111-1111-4111-8111-111111111111',
    request: { userAttributes: { email }, ...(ticket === undefined ? {} : { validationData: { sns_signup_ticket: ticket } }) },
    response: {},
  }
}

function setup({ mode, key = KEY, fail = false } = {}) {
  const logs = []
  const reads = []
  const handler = lambda.createHandler({
    client: { send: async () => { throw new Error('must not call Cognito') } },
    environment: { SIGNUP_TICKET_PARAMETER: PARAMETER, ...(mode ? { SIGNUP_TICKET_MODE: mode } : {}) },
    readParameter: async (name) => {
      reads.push(name)
      if (fail) throw new Error('AccessDeniedException')
      return key
    },
    now: () => NOW,
    log: (line) => logs.push(line),
  })
  return { handler, logs, reads }
}

const REFUSED = { name: 'Error', message: 'Please sign up on the Sea N Shore website.' }

test('enforce: a valid ticket for this email passes, whatever the case or spacing of the address', async () => {
  const { handler, logs, reads } = setup({ mode: 'enforce' })
  for (const email of [EMAIL, ' captain.ahab@mariners.in ']) {
    const event = signUpEvent(email, ticketFor(EMAIL, NOW + lambda.SIGNUP_TICKET_TTL_MS))
    assert.equal(await handler(event), event)
  }
  const soon = signUpEvent(EMAIL, ticketFor(EMAIL, NOW + 1))
  assert.equal(await handler(soon), soon)
  assert.deepEqual(reads, [PARAMETER], 'the key is read once per container')
  assert.deepEqual(logs, Array(3).fill('signup_ticket_check result=valid mode=enforce'))
})

test('enforce: missing, wrong-email, expired, tampered, too-far-future and malformed tickets are refused', async () => {
  const { handler, logs } = setup({ mode: 'enforce' })
  const good = ticketFor(EMAIL, NOW + 60_000)
  const flip = (ticket) => ticket.slice(0, -1) + (ticket.endsWith('0') ? '1' : '0')
  const cases = [
    ['missing', undefined, 'missing'],
    ['empty', '', 'missing'],
    ['not a string', 12345, 'missing'],
    ['wrong email', ticketFor('someone.else@mariners.in', NOW + 60_000), 'invalid'],
    ['expired', ticketFor(EMAIL, NOW - 1), 'invalid'],
    ['expiring now', ticketFor(EMAIL, NOW), 'invalid'],
    ['too far ahead', ticketFor(EMAIL, NOW + lambda.SIGNUP_TICKET_TTL_MS + 1), 'invalid'],
    ['tampered MAC', flip(good), 'invalid'],
    ['tampered expiry', good.replace(`v1.${NOW + 60_000}.`, `v1.${NOW + 60_001}.`), 'invalid'],
    ['other key', ticketFor(EMAIL, NOW + 60_000, 'z'.repeat(64)), 'invalid'],
    ['upper-case hex', good.toUpperCase().replace('V1.', 'v1.'), 'invalid'],
    ['v2', good.replace(/^v1\./, 'v2.'), 'invalid'],
    ['trailing text', good + 'x', 'invalid'],
  ]
  for (const [label, ticket, result] of cases) {
    logs.length = 0
    await assert.rejects(handler(signUpEvent(EMAIL, ticket)), REFUSED, label)
    assert.deepEqual(logs, [`signup_ticket_check result=${result} mode=enforce`], label)
  }
  // An event without an email address cannot carry a valid ticket.
  await assert.rejects(handler(signUpEvent(undefined, good)), REFUSED)
})

test('enforce: an unreadable, placeholder or short key refuses every email sign-up, and is retried', async () => {
  for (const options of [{ fail: true }, { key: 'set-in-aws-console' }, { key: 'short' }, { key: '' }]) {
    const { handler, logs, reads } = setup({ mode: 'enforce', ...options })
    await assert.rejects(handler(signUpEvent(EMAIL, ticketFor(EMAIL, NOW + 60_000))), REFUSED)
    await assert.rejects(handler(signUpEvent(EMAIL, ticketFor(EMAIL, NOW + 60_000))), REFUSED)
    assert.equal(reads.length, 2, 'a failed read is not cached')
    assert.deepEqual(logs, Array(2).fill('signup_ticket_check result=key_unavailable mode=enforce'))
  }
  const noParameter = lambda.createHandler({
    client: {}, environment: { SIGNUP_TICKET_MODE: 'enforce' }, readParameter: async () => KEY, now: () => NOW, log: () => {},
  })
  await assert.rejects(noParameter(signUpEvent(EMAIL, ticketFor(EMAIL, NOW + 60_000))), REFUSED)
})

test('a key read slower than 2 seconds counts as key_unavailable (report mode lets the sign-up through)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const logs = []
  const handler = lambda.createHandler({
    client: {}, environment: { SIGNUP_TICKET_PARAMETER: PARAMETER }, readParameter: () => new Promise(() => {}), now: () => NOW, log: (line) => logs.push(line),
  })
  const event = signUpEvent(EMAIL, ticketFor(EMAIL, NOW + 60_000))
  const pending = handler(event)
  await Promise.resolve()
  t.mock.timers.tick(2_000)
  assert.equal(await pending, event)
  assert.deepEqual(logs, ['signup_ticket_check result=key_unavailable mode=report'])
})

test('report (the default) never refuses for the ticket and logs one line without the email or the ticket', async () => {
  for (const mode of ['report', undefined, 'ENFORCE', 'something-else']) {
    const { handler, logs } = setup({ mode })
    const cases = [
      [ticketFor(EMAIL, NOW + 60_000), 'valid'],
      [undefined, 'missing'],
      [ticketFor(EMAIL, NOW - 1), 'invalid'],
      [ticketFor('other@mariners.in', NOW + 60_000), 'invalid'],
    ]
    for (const [ticket, result] of cases) {
      const event = signUpEvent(EMAIL, ticket)
      assert.equal(await handler(event), event)
      assert.equal(logs.at(-1), `signup_ticket_check result=${result} mode=report`)
    }
    assert.equal(logs.length, cases.length)
    const joined = logs.join('\n').toLowerCase()
    assert.doesNotMatch(joined, /mariners|captain|@|v1\./)
  }
  const unavailable = setup({ mode: 'report', fail: true })
  const event = signUpEvent(EMAIL, ticketFor(EMAIL, NOW + 60_000))
  assert.equal(await unavailable.handler(event), event)
  assert.deepEqual(unavailable.logs, ['signup_ticket_check result=key_unavailable mode=report'])
})

test('the disposable-domain check still runs first, in both modes', async () => {
  for (const mode of ['report', 'enforce']) {
    const { handler, logs } = setup({ mode })
    await assert.rejects(handler(signUpEvent('a@mailinator.com', ticketFor('a@mailinator.com', NOW + 60_000))), /disposable_email_blocked/)
    assert.deepEqual(logs, [])
  }
})

test('Google (PreSignUp_ExternalProvider) and AdminCreateUser are never checked for a ticket', async () => {
  const reads = []
  const logs = []
  const handler = lambda.createHandler({
    client: { send: async () => ({ Users: [] }) },
    environment: { SIGNUP_TICKET_PARAMETER: PARAMETER, SIGNUP_TICKET_MODE: 'enforce' },
    readParameter: async (name) => { reads.push(name); return KEY },
    now: () => NOW,
    log: (line) => logs.push(line),
  })
  const admin = { ...signUpEvent('member@mariners.in'), triggerSource: 'PreSignUp_AdminCreateUser' }
  assert.equal(await handler(admin), admin)
  const phone = { ...signUpEvent('phone-0123456789abcdef@auth.seaandshore.in'), triggerSource: 'PreSignUp_AdminCreateUser' }
  assert.equal(await handler(phone), phone)
  const google = {
    triggerSource: 'PreSignUp_ExternalProvider',
    userPoolId: 'ap-south-1_example',
    userName: 'Google_1234567890',
    request: { userAttributes: { email: 'member@mariners.in', email_verified: 'true' } },
    response: {},
  }
  assert.equal(await handler(google), google)
  assert.deepEqual(reads, [])
  assert.deepEqual(logs, [])
})

test('the handler stays async and reads the key from SSM with decryption', () => {
  assert.match(lambdaSource, /return async function handler\(event\)/)
  assert.doesNotMatch(lambdaSource, /callback/)
  assert.match(lambdaSource, /const SSM_MODULE = '@aws-sdk\/client-ssm'/)
  assert.match(lambdaSource, /new GetParameterCommand\(\{ Name: name, WithDecryption: true \}\)/)
  assert.match(lambdaSource, /environment\.SIGNUP_TICKET_MODE === 'enforce' \? 'enforce' : 'report'/)
})

test('the ticket format, HMAC string, TTL, attribute and placeholder equal the app (signup-gate.ts)', () => {
  const hmac = /createHmac\('sha256', key\)\.update\(`sns-signup-ticket\|v1\|\$\{email\.trim\(\)\.toLowerCase\(\)\}\|\$\{expiresAt\}`\)\.digest\('hex'\)/
  assert.match(appSource, hmac)
  assert.match(lambdaSource, hmac)
  const pattern = '/^v1\\.(\\d{13})\\.([0-9a-f]{64})$/.exec(ticket)'
  assert.ok(appSource.includes(pattern), 'app ticket pattern')
  assert.ok(lambdaSource.includes(pattern), 'Lambda ticket pattern')
  const window = /if \(!\(expiresAt > now\) \|\| expiresAt - now > SIGNUP_TICKET_TTL_MS\) return false/
  assert.match(appSource, window)
  assert.match(lambdaSource, window)
  assert.match(appSource, /return `v1\.\$\{expiresAt\}\.\$\{signatureOf\(key, email, expiresAt\)\}`/)
  assert.match(appSource, /const expiresAt = now \+ SIGNUP_TICKET_TTL_MS/)
  for (const source of [appSource, lambdaSource]) {
    assert.match(source, /export const SIGNUP_TICKET_TTL_MS = 10 \* 60_000\n/)
    assert.match(source, /export const SIGNUP_TICKET_ATTRIBUTE = 'sns_signup_ticket'\n/)
    assert.match(source, /SSM_PLACEHOLDER = 'set-in-aws-console'\n/)
    assert.match(source, /&& trimmed !== SSM_PLACEHOLDER && trimmed\.length >= 16 \? trimmed : null/)
    assert.match(source, /timingSafeEqual\(wanted, actual\)/)
  }
  assert.equal(lambda.SIGNUP_TICKET_TTL_MS, 600_000)
  assert.equal(lambda.SIGNUP_TICKET_ATTRIBUTE, 'sns_signup_ticket')
  // The ticket this test issues is what the app would issue: same verify function on both sides.
  assert.equal(lambda.verifySignupTicket(KEY, EMAIL, ticketFor(EMAIL, NOW + 1000), NOW), true)
})
