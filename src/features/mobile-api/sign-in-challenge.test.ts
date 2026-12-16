import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { CHALLENGE_TTL_SECONDS, openSignInChallenge, sealSignInChallenge } from './sign-in-challenge'

const key = randomBytes(32)
const challenge = { session: 'placeholder-cognito-session', username: 'member@example.com' }
const issuedAt = Date.UTC(2026, 11, 13, 12, 0, 0)

describe('sealed sign-in challenge (mobile authenticator step)', () => {
  it('opens with the same key within three minutes, and hides what it holds', () => {
    const sealed = sealSignInChallenge(key, challenge, issuedAt)
    expect(sealed).not.toContain('member')
    expect(sealed).not.toContain('placeholder')
    expect(openSignInChallenge(key, sealed, issuedAt + CHALLENGE_TTL_SECONDS * 1000)).toEqual(challenge)
  })

  it('is refused when expired, from the future, under another key, or changed', () => {
    const sealed = sealSignInChallenge(key, challenge, issuedAt)
    expect(openSignInChallenge(key, sealed, issuedAt + CHALLENGE_TTL_SECONDS * 1000 + 1)).toBeNull()
    expect(openSignInChallenge(key, sealed, issuedAt - 1)).toBeNull()
    expect(openSignInChallenge(randomBytes(32), sealed, issuedAt)).toBeNull()
    const [version, iv, tag, body] = sealed.split('.')
    // Change the body's first character: it always carries six whole bits of ciphertext, so the bytes always change
    // (the old swap could pick the character already there, about one run in 64, and left the body unchanged).
    const flipped = `${body!.startsWith('A') ? 'B' : 'A'}${body!.slice(1)}`
    expect(flipped).not.toBe(body)
    expect(openSignInChallenge(key, [version, iv, tag, flipped].join('.'), issuedAt)).toBeNull()
    expect(openSignInChallenge(key, `${sealed}.extra`, issuedAt)).toBeNull()
    expect(openSignInChallenge(key, 'not-a-challenge', issuedAt)).toBeNull()
  })
})
