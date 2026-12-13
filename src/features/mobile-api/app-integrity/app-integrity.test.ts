import { generateKeyPairSync, createVerify } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import fixture from './app-attest.fixture.json'
import { APPLE_APP_ATTESTATION_ROOT_CA } from './apple-root-ca'
import { verifyAppAttestation, type AppAttestConfig } from './app-attest'
import { decodeCbor, CborError } from './cbor'
import { integrityClientData, integrityRequestHash, issueIntegrityChallenge, verifyIntegrityChallenge } from './challenge'
import { appAttestConfig, appSignUpMode, playIntegrityConfig } from './config'
import { checkPlayIntegrityVerdict, createPlayIntegrityDecoder, parseServiceAccount, type PlayIntegrityPayload } from './play-integrity'
import { createAppIntegrityVerifier } from './verifier'

/**
 * App sign-up's bot check. The App Attest fixture is a throwaway test root, intermediate and key certificate made with
 * openssl in Apple's exact layout (app-attest.fixture.json); it is not an Apple certificate.
 */
const KEY = Buffer.alloc(32, 7)
const NOW = Date.parse('2027-06-01T00:00:00Z')

describe('the one-time challenge', () => {
  it('is good for five minutes, under our key only, and cannot be altered', () => {
    const challenge = issueIntegrityChallenge(KEY, NOW)
    expect(verifyIntegrityChallenge(KEY, challenge, NOW + 299_000)).toBe(true)
    expect(verifyIntegrityChallenge(KEY, challenge, NOW + 300_000)).toBe(false)
    expect(verifyIntegrityChallenge(Buffer.alloc(32, 8), challenge, NOW)).toBe(false)
    const [version, expires, nonce, mac] = challenge.split('.')
    expect(verifyIntegrityChallenge(KEY, [version, Number(expires) + 60_000, nonce, mac].join('.'), NOW)).toBe(false)
    expect(verifyIntegrityChallenge(KEY, 'c1.nonsense', NOW)).toBe(false)
    expect(issueIntegrityChallenge(KEY, NOW)).not.toBe(challenge)
  })

  it('is vouched for together with the sign-up email, normalised the same way on both sides', () => {
    expect(integrityClientData('c1.x', ' Member@Example.org ')).toBe('sea-n-shore/app-sign-up/v1|c1.x|member@example.org')
    expect(integrityRequestHash('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})

/** A minimal CBOR encoder for the tests (maps with text keys, arrays, byte and text strings). */
function cbor(value: unknown): Buffer {
  const head = (major: number, length: number) => length < 24 ? Buffer.from([(major << 5) | length])
    : length < 256 ? Buffer.from([(major << 5) | 24, length])
      : Buffer.from([(major << 5) | 25, length >> 8, length & 0xff])
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value])
  if (typeof value === 'string') return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)])
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(cbor)])
  const entries = Object.entries(value as Record<string, unknown>)
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([key, item]) => [cbor(key), cbor(item)])])
}

function attestation(environment: 'production' | 'development', overrides: { authData?: Buffer; fmt?: string } = {}) {
  const leaf = Buffer.from(fixture[environment].leaf, 'base64')
  return cbor({
    fmt: overrides.fmt ?? 'apple-appattest',
    attStmt: { x5c: [leaf, Buffer.from(fixture.intermediate, 'base64')], receipt: Buffer.alloc(0) },
    authData: overrides.authData ?? Buffer.from(fixture[environment].authData, 'base64'),
  }).toString('base64')
}

const config: AppAttestConfig = { appId: fixture.appId, rootCaPem: fixture.rootPem, allowDevelopment: false }
const check = (overrides: Partial<Parameters<typeof verifyAppAttestation>[0]> = {}) => verifyAppAttestation({
  attestation: attestation('production'), keyId: fixture.keyId, clientData: fixture.clientData, config, now: new Date(NOW), ...overrides,
})

describe('Apple App Attest', () => {
  it('accepts a genuine attestation for our app, key, challenge and email', () => {
    expect(check()).toEqual({ ok: true })
  })

  it('refuses one made for another challenge or email', () => {
    expect(check({ clientData: fixture.clientData.replace('member@', 'other@') })).toEqual({ ok: false, reason: 'nonce' })
  })

  it('refuses another app, another key, and altered key data', () => {
    expect(check({ config: { ...config, appId: 'TEAMID1234.com.example.other' } })).toEqual({ ok: false, reason: 'app_id' })
    expect(check({ keyId: Buffer.alloc(32, 1).toString('base64') })).toEqual({ ok: false, reason: 'key_id' })
    const authData = Buffer.from(fixture.production.authData, 'base64')
    authData[0] ^= 1
    // A changed authData no longer matches the nonce Apple signed.
    expect(check({ attestation: attestation('production', { authData }) })).toEqual({ ok: false, reason: 'nonce' })
  })

  it('refuses a chain that does not lead to the configured root (here: Apple’s real root), and expired certificates', () => {
    expect(check({ config: { ...config, rootCaPem: APPLE_APP_ATTESTATION_ROOT_CA } })).toEqual({ ok: false, reason: 'chain' })
    expect(check({ now: new Date('2040-01-01T00:00:00Z') })).toEqual({ ok: false, reason: 'validity' })
    expect(check({ config: { ...config, rootCaPem: null } })).toEqual({ ok: false, reason: 'root_ca_missing' })
  })

  it('takes development builds only where allowed (staging)', () => {
    const development = { attestation: attestation('development') }
    expect(check(development)).toEqual({ ok: false, reason: 'environment' })
    expect(check({ ...development, config: { ...config, allowDevelopment: true } })).toEqual({ ok: true })
  })

  it('refuses malformed input without throwing', () => {
    expect(check({ attestation: 'not-cbor' })).toEqual({ ok: false, reason: 'malformed' })
    expect(check({ attestation: attestation('production', { fmt: 'packed' }) })).toEqual({ ok: false, reason: 'format' })
    expect(check({ keyId: 'c2hvcnQ=' })).toEqual({ ok: false, reason: 'key_id_shape' })
  })

  it('ships Apple’s real root certificate', () => {
    expect(APPLE_APP_ATTESTATION_ROOT_CA).toContain('MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYw')
  })
})

describe('the CBOR reader', () => {
  it('reads maps, arrays, strings and integers, and refuses trailing or unsupported data', () => {
    const decoded = decodeCbor(cbor({ a: [Buffer.from([1, 2]), 'x'] })) as Map<string, unknown>
    expect(decoded.get('a')).toEqual([Buffer.from([1, 2]), 'x'])
    expect(decodeCbor(Buffer.from([0x19, 0x01, 0x00]))).toBe(256)
    expect(decodeCbor(Buffer.from([0x20]))).toBe(-1)
    expect(() => decodeCbor(Buffer.from([0x01, 0x02]))).toThrow(CborError)
    expect(() => decodeCbor(Buffer.from([0x5f]))).toThrow(CborError)
    expect(() => decodeCbor(Buffer.from([0x45, 1]))).toThrow(CborError)
  })
})

const play = { packageName: 'net.seanshore.app', certificateDigests: [] as string[] }
const verdict = (overrides: Partial<PlayIntegrityPayload> = {}): PlayIntegrityPayload => ({
  requestDetails: { requestPackageName: 'net.seanshore.app', requestHash: 'hash', timestampMillis: String(NOW - 1_000) },
  appIntegrity: { appRecognitionVerdict: 'PLAY_RECOGNIZED', packageName: 'net.seanshore.app', certificateSha256Digest: ['AbC-_x'] },
  deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
  ...overrides,
})
const playCheck = (payload: PlayIntegrityPayload, configOverrides: Partial<typeof play> = {}) =>
  checkPlayIntegrityVerdict(payload, { requestHash: 'hash', config: { ...play, ...configOverrides }, now: NOW })

describe('Google Play Integrity verdicts', () => {
  it('accepts the genuine app from Play on a genuine device, for our request', () => {
    expect(playCheck(verdict())).toEqual({ ok: true })
    expect(playCheck(verdict(), { certificateDigests: ['AbC+/x=='] })).toEqual({ ok: true })
  })

  it('refuses another request, an old token, an unrecognised app, another signing key and a failed device', () => {
    expect(playCheck(verdict({ requestDetails: { ...verdict().requestDetails, requestHash: 'other' } }))).toEqual({ ok: false, reason: 'request_hash' })
    expect(playCheck(verdict({ requestDetails: { ...verdict().requestDetails, timestampMillis: NOW - 11 * 60_000 } }))).toEqual({ ok: false, reason: 'stale' })
    expect(playCheck(verdict({ appIntegrity: { appRecognitionVerdict: 'UNRECOGNIZED_VERSION', packageName: 'net.seanshore.app' } }))).toEqual({ ok: false, reason: 'app_not_recognized' })
    expect(playCheck(verdict(), { certificateDigests: ['ZZZ'] })).toEqual({ ok: false, reason: 'signing_key' })
    expect(playCheck(verdict({ deviceIntegrity: { deviceRecognitionVerdict: [] } }))).toEqual({ ok: false, reason: 'device' })
    expect(playCheck(verdict({ requestDetails: { ...verdict().requestDetails, requestPackageName: 'com.example' } }))).toEqual({ ok: false, reason: 'package' })
  })
})

describe('Google’s decoder', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const serviceAccount = { client_email: 'play-integrity@example-project.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }

  it('signs in as the service account once, then decodes tokens', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === 'https://oauth2.googleapis.com/token') {
        const assertion = new URLSearchParams(String(init?.body)).get('assertion')!
        const [header, claims, signature] = assertion.split('.')
        expect(createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(publicKey, Buffer.from(signature!, 'base64url'))).toBe(true)
        expect(JSON.parse(Buffer.from(claims!, 'base64url').toString())).toMatchObject({ iss: serviceAccount.client_email, scope: 'https://www.googleapis.com/auth/playintegrity' })
        return Response.json({ access_token: 'access', expires_in: 3600 })
      }
      expect(String(url)).toBe('https://playintegrity.googleapis.com/v1/net.seanshore.app:decodeIntegrityToken')
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer access')
      expect(JSON.parse(String(init?.body))).toEqual({ integrity_token: 'token' })
      return Response.json({ tokenPayloadExternal: verdict() })
    })
    const decode = createPlayIntegrityDecoder({ serviceAccount, packageName: 'net.seanshore.app', fetchImpl: fetchImpl as typeof fetch, now: () => NOW })
    expect(await decode('token')).toEqual(verdict())
    await decode('token')
    expect(fetchImpl.mock.calls.filter(([url]) => String(url).includes('oauth2'))).toHaveLength(1)
  })

  it('throws a short error when Google refuses', async () => {
    const decode = createPlayIntegrityDecoder({ serviceAccount, packageName: 'net.seanshore.app', fetchImpl: (async () => new Response('', { status: 403 })) as typeof fetch })
    await expect(decode('token')).rejects.toThrow('google_token_403')
  })

  it('reads only a real service account key', () => {
    expect(parseServiceAccount(JSON.stringify({ type: 'service_account', ...serviceAccount }))).toEqual(serviceAccount)
    expect(parseServiceAccount(JSON.stringify({ type: 'authorized_user' }))).toBeNull()
    expect(parseServiceAccount('{')).toBeNull()
    expect(parseServiceAccount(undefined)).toBeNull()
  })
})

describe('the verifier', () => {
  const challenge = issueIntegrityChallenge(KEY, NOW)
  const base = { challengeKey: () => KEY, appAttest: config, play, decodePlayIntegrity: null, now: () => NOW }

  it('refuses a missing key or a bad challenge before asking Apple or Google', async () => {
    const decode = vi.fn()
    await expect(createAppIntegrityVerifier({ ...base, challengeKey: () => null })({ platform: 'android', challenge, token: 't' }, 'a@b.org')).resolves.toEqual({ ok: false, reason: 'challenge_key_missing' })
    await expect(createAppIntegrityVerifier({ ...base, decodePlayIntegrity: decode })({ platform: 'android', challenge: 'c1.bad', token: 't' }, 'a@b.org')).resolves.toEqual({ ok: false, reason: 'challenge' })
    expect(decode).not.toHaveBeenCalled()
  })

  it('checks Android tokens against the hash of this challenge and email, and refuses while Google is not configured', async () => {
    const hash = integrityRequestHash(integrityClientData(challenge, 'a@b.org'))
    const decode = vi.fn(async () => verdict({ requestDetails: { requestPackageName: 'net.seanshore.app', requestHash: hash, timestampMillis: NOW } }))
    await expect(createAppIntegrityVerifier({ ...base, decodePlayIntegrity: decode })({ platform: 'android', challenge, token: 't' }, 'a@b.org')).resolves.toEqual({ ok: true })
    await expect(createAppIntegrityVerifier({ ...base, decodePlayIntegrity: decode })({ platform: 'android', challenge, token: 't' }, 'c@d.org')).resolves.toEqual({ ok: false, reason: 'request_hash' })
    await expect(createAppIntegrityVerifier(base)({ platform: 'android', challenge, token: 't' }, 'a@b.org')).resolves.toEqual({ ok: false, reason: 'play_not_configured' })
    const failing = vi.fn(async () => { throw new Error('play_integrity_500') })
    await expect(createAppIntegrityVerifier({ ...base, decodePlayIntegrity: failing })({ platform: 'android', challenge, token: 't' }, 'a@b.org')).resolves.toEqual({ ok: false, reason: 'play_integrity_500' })
  })

  it('checks iOS attestations against this challenge and email', async () => {
    const result = await createAppIntegrityVerifier(base)({ platform: 'ios', challenge, keyId: fixture.keyId, attestation: attestation('production') }, 'member@example.org')
    // The fixture was made for a fixed challenge, so a fresh one cannot match: the nonce check is what refuses it.
    expect(result).toEqual({ ok: false, reason: 'nonce' })
  })
})

describe('the switch and its settings', () => {
  it('is off wherever Turnstile is configured until MOBILE_APP_SIGN_UP_ENABLED is "true"', () => {
    expect(appSignUpMode({ TURNSTILE_SECRET_KEY: 's'.repeat(32) })).toBe('off')
    expect(appSignUpMode({ TURNSTILE_SECRET_KEY: 's'.repeat(32), MOBILE_APP_SIGN_UP_ENABLED: 'yes' })).toBe('off')
    expect(appSignUpMode({ TURNSTILE_SECRET_KEY: 's'.repeat(32), MOBILE_APP_SIGN_UP_ENABLED: 'true' })).toBe('app_check')
    expect(appSignUpMode({})).toBe('open')
  })

  it('refuses iOS proofs until a valid Apple team id is set, and allows development builds only when told', () => {
    expect(appAttestConfig({})).toEqual({ appId: 'UNSET.net.seanshore.app', rootCaPem: null, allowDevelopment: false })
    expect(appAttestConfig({ APPLE_TEAM_ID: 'AB12CD34EF', MOBILE_APP_ATTEST_ALLOW_DEVELOPMENT: 'true' })).toEqual({
      appId: 'AB12CD34EF.net.seanshore.app', rootCaPem: APPLE_APP_ATTESTATION_ROOT_CA, allowDevelopment: true,
    })
  })

  it('takes Play Console’s signing key fingerprint as shown there (hex with colons)', () => {
    const hex = Array.from({ length: 32 }, (_, index) => index.toString(16).padStart(2, '0').toUpperCase()).join(':')
    expect(playIntegrityConfig({ PLAY_APP_SIGNING_CERT_SHA256: ` ${hex} ` }).certificateDigests).toEqual([
      Buffer.from(Array.from({ length: 32 }, (_, index) => index)).toString('base64url'),
    ])
  })
})
