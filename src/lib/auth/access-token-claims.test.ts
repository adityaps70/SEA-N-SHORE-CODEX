import { describe, expect, it } from 'vitest'
import { decodeAccessTokenClaims } from './access-token-claims'

const token = (claims: Record<string, unknown>) => `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`

describe('decodeAccessTokenClaims: client and sign-in time (mobile app)', () => {
  it('reads the app client a sign-in came from and when the member last signed in', () => {
    expect(decodeAccessTokenClaims(token({ client_id: 'abcdefghijklmnopqrstuvwxyz', auth_time: 1_765_000_000 }))).toMatchObject({
      clientId: 'abcdefghijklmnopqrstuvwxyz',
      authTime: 1_765_000_000,
    })
  })

  it('ignores claims of the wrong shape', () => {
    expect(decodeAccessTokenClaims(token({ client_id: 'not a client!', auth_time: '1765000000' }))).toMatchObject({ clientId: null, authTime: null })
    expect(decodeAccessTokenClaims(token({ auth_time: -5 })).authTime).toBeNull()
    expect(decodeAccessTokenClaims('garbage')).toEqual({ originJti: null, jti: null, scopes: [], clientId: null, authTime: null })
  })
})
