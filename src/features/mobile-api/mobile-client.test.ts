import { describe, expect, it } from 'vitest'
import { mobileCognitoClientId } from './mobile-client'

describe('mobileCognitoClientId', () => {
  it('uses only a well-formed AWS_COGNITO_MOBILE_CLIENT_ID (never the website client)', () => {
    expect(mobileCognitoClientId({ AWS_COGNITO_MOBILE_CLIENT_ID: ' 1a2b3c4d5e6f7g8h9i0j ', AWS_COGNITO_CLIENT_ID: 'webclient123456' })).toBe('1a2b3c4d5e6f7g8h9i0j')
    expect(mobileCognitoClientId({ AWS_COGNITO_CLIENT_ID: 'webclient123456' })).toBeNull()
    expect(mobileCognitoClientId({ AWS_COGNITO_MOBILE_CLIENT_ID: 'short' })).toBeNull()
    expect(mobileCognitoClientId({ AWS_COGNITO_MOBILE_CLIENT_ID: 'has spaces in it 12345' })).toBeNull()
  })
})
