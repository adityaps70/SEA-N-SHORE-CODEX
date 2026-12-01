// Sign-up protection (owner, 1 Dec): our CI test runs sign up with @example.com addresses. The Cognito custom email
// sender must never send any email to such an address, for any trigger source: it decrypts the code (the staging E2E
// checks that) and stops before reading the Resend key or calling Resend.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const lambda = await import('../../infra/aws/app/lambda/cognito-resend-email-sender.mjs')
const fixtures = JSON.parse(readFileSync(new URL('../../src/features/auth/__fixtures__/encryption-sdk-messages.json', import.meta.url), 'utf8'))
const KEY_ARN = fixtures.keyArn
const message = fixtures.fixtures.find((item) => item.label === 'code').message

// Every trigger source Cognito can hand a custom email sender, plus the ones this function knows.
const TRIGGER_SOURCES = [...new Set([
  ...lambda.SUPPORTED_TRIGGER_SOURCES,
  'CustomEmailSender_SignUp',
  'CustomEmailSender_ResendCode',
  'CustomEmailSender_ForgotPassword',
  'CustomEmailSender_UpdateUserAttribute',
  'CustomEmailSender_VerifyUserAttribute',
  'CustomEmailSender_AdminCreateUser',
  'CustomEmailSender_AccountTakeOverNotification',
  'CustomEmailSender_Authentication',
])]
const EXAMPLE_ADDRESSES = [
  'sea-n-shore-e2e-1-seafarer@example.com',
  'Sea-N-Shore-E2E@EXAMPLE.COM',
  ' padded@example.com ',
  'a@mail.example.com',
]

function setup() {
  const calls = { fetch: 0, secrets: 0, kms: 0 }
  const logs = []
  const handler = lambda.createHandler({
    environment: { COGNITO_EMAIL_KMS_KEY_ARN: KEY_ARN, RESEND_SECRET_ID: 'sea-n-shore/resend', SITE_URL: 'https://seanshore.in' },
    kms: {
      decrypt: async (input) => {
        calls.kms += 1
        const plaintext = fixtures.dataKeys[Buffer.from(input.CiphertextBlob).toString('base64')]
        if (!plaintext) throw new Error('InvalidCiphertextException')
        return { KeyId: input.KeyId, Plaintext: Buffer.from(plaintext, 'base64') }
      },
    },
    secrets: { getSecretValue: async () => { calls.secrets += 1; return { SecretString: JSON.stringify({ RESEND_API_KEY: 're_test_key_123' }) } } },
    fetch: async () => { calls.fetch += 1; return new Response(JSON.stringify({ id: 'email_1' }), { status: 200 }) },
  })
  return { handler, calls, logs }
}

function event(triggerSource, email, code = message) {
  return {
    version: '1',
    triggerSource,
    region: 'ap-south-1',
    userPoolId: 'ap-south-1_example',
    userName: '11111111-1111-4111-8111-111111111111',
    request: { type: 'customEmailSenderRequestV1', code, userAttributes: { email, email_verified: 'false' } },
  }
}

async function quietly(run) {
  const original = console.log
  const lines = []
  console.log = (line) => lines.push(String(line))
  try {
    return { result: await run(), lines }
  } catch (error) {
    return { error, lines }
  } finally {
    console.log = original
  }
}

test('no trigger source ever sends to an @example.com address (nor reads the Resend key)', async () => {
  assert.ok(lambda.SUPPORTED_TRIGGER_SOURCES.length >= 7)
  for (const triggerSource of TRIGGER_SOURCES) {
    for (const email of EXAMPLE_ADDRESSES) {
      const { handler, calls } = setup()
      const { error, lines } = await quietly(() => handler(event(triggerSource, email)))
      assert.equal(error, undefined, `${triggerSource} ${email}`)
      assert.equal(calls.fetch, 0, `${triggerSource} ${email} must not call Resend`)
      assert.equal(calls.secrets, 0, `${triggerSource} ${email} must not read the Resend key`)
      const expected = lambda.SUPPORTED_TRIGGER_SOURCES.includes(triggerSource) ? 'reserved_recipient' : 'skipped'
      assert.match(lines.join('\n'), new RegExp(`"outcome":"${expected}"`), `${triggerSource} ${email}`)
      assert.doesNotMatch(lines.join('\n').toLowerCase(), /example\.com/)
    }
  }
})

test('a bad code to an @example.com address fails and sends nothing', async () => {
  for (const triggerSource of lambda.SUPPORTED_TRIGGER_SOURCES) {
    const { handler, calls } = setup()
    const { error } = await quietly(() => handler(event(triggerSource, 'e2e@example.com', 'bm90LWEtbWVzc2FnZQ==')))
    assert.match(String(error?.message), /cognito_email_decrypt_failed/)
    assert.equal(calls.fetch, 0)
    assert.equal(calls.secrets, 0)
  }
})

test('control: a real address with the same events does send, so the checks above are meaningful', async () => {
  for (const triggerSource of lambda.SUPPORTED_TRIGGER_SOURCES) {
    const { handler, calls } = setup()
    const { error } = await quietly(() => handler(event(triggerSource, 'member@mariners.in')))
    assert.equal(error, undefined, triggerSource)
    assert.equal(calls.fetch, 1, triggerSource)
  }
  for (const address of ['a@example.com', 'A@Example.Com', 'a@x.example.com']) assert.equal(lambda.isReservedRecipient(address), true, address)
  for (const address of ['a@notexample.com', 'a@example.com.au', 'a@example.co']) assert.equal(lambda.isReservedRecipient(address), false, address)
})
