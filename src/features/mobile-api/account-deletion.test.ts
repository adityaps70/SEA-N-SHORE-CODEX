import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { DeletionReauth } from '@/features/account-deletion/reauth'
import { AccountDeletionError } from '@/features/account-deletion/service'
import { createMobileAccountDeletion } from './account-deletion'

const NOW = Date.UTC(2026, 11, 20, 10, 0, 0)
const member: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub-1', email: 'member@example.org' }

function token(claims: Record<string, unknown>) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${part({ alg: 'RS256' })}.${part(claims)}.signature`
}

const recentToken = token({ username: 'cognito-user', auth_time: (NOW - 2 * 60_000) / 1000 })
const oldToken = token({ username: 'cognito-user', auth_time: (NOW - 60 * 60_000) / 1000 })

function request(method: 'GET' | 'POST', accessToken: string, body?: unknown) {
  return new Request('https://example.test/api/mobile/v1/account/delete', {
    method,
    headers: { authorization: `Bearer ${accessToken}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function setup(reauth: DeletionReauth = { method: 'password' }, options: { apple?: boolean; autoRenew?: boolean } = {}) {
  const deps = {
    reauth: vi.fn(async () => reauth),
    signsInWithApple: vi.fn(async () => options.apple ?? false),
    autoRenewOn: vi.fn(async () => options.autoRenew ?? false),
    deleteWithPassword: vi.fn(async () => ({ ok: true })),
    deleteVerified: vi.fn(async () => ({ ok: true })),
    now: () => NOW,
  }
  return { deletion: createMobileAccountDeletion(deps), deps }
}

describe('mobile account deletion: status', () => {
  it('tells an email account it can use its password, and whether it signed in recently', async () => {
    const { deletion, deps } = setup({ method: 'password' }, { autoRenew: true })
    const response = await deletion.status(member, request('GET', oldToken))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ available: true, passwordAvailable: true, signedInRecently: false, autoRenewOn: true })
    expect(deps.signsInWithApple).toHaveBeenCalledWith('cognito-user')
    expect((await (await deletion.status(member, request('GET', recentToken))).json()).signedInRecently).toBe(true)
  })

  it('does not offer a password to Google or Apple accounts', async () => {
    const google = setup({ method: 'recent_sign_in', username: 'google_123', fresh: false })
    expect(await (await google.deletion.status(member, request('GET', oldToken))).json()).toMatchObject({ available: true, passwordAvailable: false })
    const apple = setup({ method: 'password' }, { apple: true })
    expect(await (await apple.deletion.status(member, request('GET', oldToken))).json()).toMatchObject({ available: true, passwordAvailable: false })
  })

  it('says a legacy mobile-number account cannot be deleted in the app', async () => {
    const { deletion } = setup({ method: 'unavailable' })
    expect(await (await deletion.status(member, request('GET', recentToken))).json()).toMatchObject({ available: false, passwordAvailable: false })
  })
})

describe('mobile account deletion: delete', () => {
  it('deletes with the password, removing the Cognito user by name', async () => {
    const { deletion, deps } = setup()
    const response = await deletion.remove(member, request('POST', oldToken, { confirmation: 'DELETE', password: 'correct horse' }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ deleted: true })
    expect(deps.deleteWithPassword).toHaveBeenCalledWith({
      profileId: member.id, email: member.email, password: 'correct horse', cognitoSub: 'sub-1', sessionAccessToken: oldToken, username: 'cognito-user',
    })
    expect(deps.deleteVerified).not.toHaveBeenCalled()
  })

  it('deletes a Google account after a recent sign-in, by its Cognito user name', async () => {
    const { deletion, deps } = setup({ method: 'recent_sign_in', username: 'google_123', fresh: true })
    const response = await deletion.remove(member, request('POST', recentToken, { confirmation: 'DELETE' }))
    expect(response.status).toBe(200)
    expect(deps.deleteVerified).toHaveBeenCalledWith({ profileId: member.id, cognitoSub: 'sub-1', username: 'google_123' })
  })

  it('deletes an Apple (or any email) account after a recent sign-in without a password', async () => {
    const { deletion, deps } = setup({ method: 'password' }, { apple: true })
    expect((await deletion.remove(member, request('POST', recentToken, { confirmation: 'DELETE' }))).status).toBe(200)
    expect(deps.deleteVerified).toHaveBeenCalledWith({ profileId: member.id, cognitoSub: 'sub-1', username: 'cognito-user' })
  })

  it('asks for a recent sign-in when there is neither a password nor one', async () => {
    const google = setup({ method: 'recent_sign_in', username: 'google_123', fresh: false })
    const response = await google.deletion.remove(member, request('POST', oldToken, { confirmation: 'DELETE', password: 'ignored' }))
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe('recent_sign_in_required')
    expect(google.deps.deleteVerified).not.toHaveBeenCalled()
    expect(google.deps.deleteWithPassword).not.toHaveBeenCalled()

    const email = setup()
    expect((await (await email.deletion.remove(member, request('POST', oldToken, { confirmation: 'DELETE' }))).json()).error.code).toBe('recent_sign_in_required')
  })

  it('refuses without DELETE, with unknown fields, or for a legacy account', async () => {
    const { deletion, deps } = setup()
    expect((await deletion.remove(member, request('POST', recentToken, { confirmation: 'delete' }))).status).toBe(400)
    expect((await deletion.remove(member, request('POST', recentToken, { confirmation: 'DELETE', profileId: 'x' }))).status).toBe(400)
    const legacy = setup({ method: 'unavailable' })
    const response = await legacy.deletion.remove(member, request('POST', recentToken, { confirmation: 'DELETE' }))
    expect(response.status).toBe(409)
    expect((await response.json()).error.code).toBe('not_available')
    expect(deps.deleteVerified).not.toHaveBeenCalled()
  })

  it.each([
    ['account_deletion_reauthentication_failed', 403, 'password_incorrect'],
    ['account_deletion_reauthentication_unavailable', 409, 'not_available'],
    ['account_deletion_billing_cancel_failed', 409, 'conflict'],
    ['account_deletion_cleanup_failed', 500, 'server_error'],
  ] as const)('answers %s as %i %s (never 401, which signs the app out)', async (code, status, mobileCode) => {
    const { deletion, deps } = setup()
    deps.deleteWithPassword.mockRejectedValueOnce(new AccountDeletionError(code))
    const response = await deletion.remove(member, request('POST', oldToken, { confirmation: 'DELETE', password: 'pw' }))
    expect(response.status).toBe(status)
    expect((await response.json()).error.code).toBe(mobileCode)
  })

  it('lets unexpected errors reach the route wrapper', async () => {
    const { deletion, deps } = setup()
    deps.deleteWithPassword.mockRejectedValueOnce(new Error('database down'))
    await expect(deletion.remove(member, request('POST', oldToken, { confirmation: 'DELETE', password: 'pw' }))).rejects.toThrow('database down')
  })
})
