import { describe, expect, it, vi } from 'vitest'
import { AppleAccountConflict, createAppleAccounts } from './accounts'

function user(username: string, overrides: { status?: string; enabled?: boolean; verified?: string } = {}) {
  return {
    Username: username,
    UserStatus: overrides.status ?? 'CONFIRMED',
    Enabled: overrides.enabled ?? true,
    Attributes: [{ Name: 'email', Value: 'member@example.com' }, { Name: 'email_verified', Value: overrides.verified ?? 'true' }],
  }
}

function accountsWith(...responses: unknown[]) {
  const send = vi.fn()
  for (const response of responses) send.mockResolvedValueOnce(response)
  return { send, accounts: createAppleAccounts({ userPoolId: 'ap-south-1_example', client: { send } as never }) }
}

describe('Apple accounts (the Google linking rule)', () => {
  it('links to exactly one enabled account with a verified email', async () => {
    const { accounts, send } = accountsWith({ Users: [user('local-1'), user('Google_123', { status: 'EXTERNAL_PROVIDER' })] })
    await expect(accounts.findByEmail('member@example.com')).resolves.toEqual({ kind: 'existing', username: 'local-1' })
    expect(send.mock.calls[0]?.[0].input.Filter).toBe('email = "member@example.com"')
  })

  it('finds no account when only a Google sign-in has that email', async () => {
    const { accounts } = accountsWith({ Users: [user('Google_123', { status: 'EXTERNAL_PROVIDER' })] })
    await expect(accounts.findByEmail('member@example.com')).resolves.toEqual({ kind: 'none' })
  })

  it('refuses an unverified, disabled or ambiguous match', async () => {
    for (const users of [[user('a', { verified: 'false' })], [user('a', { enabled: false })], [user('a'), user('b')]]) {
      const { accounts } = accountsWith({ Users: users })
      await expect(accounts.findByEmail('member@example.com')).resolves.toEqual({ kind: 'conflict' })
    }
  })

  it('creates a confirmed account with Apple’s verified email and no welcome email', async () => {
    const { accounts, send } = accountsWith({ User: { Username: 'new-uuid' } }, {})
    await expect(accounts.create({ email: 'member@privaterelay.appleid.com', name: 'Asha Rao' })).resolves.toBe('new-uuid')
    const created = send.mock.calls[0]?.[0].input
    expect(created).toMatchObject({ Username: 'member@privaterelay.appleid.com', MessageAction: 'SUPPRESS' })
    expect(created.UserAttributes).toEqual(expect.arrayContaining([
      { Name: 'email_verified', Value: 'true' },
      { Name: 'name', Value: 'Asha Rao' },
    ]))
    const password = send.mock.calls[1]?.[0].input
    expect(password).toMatchObject({ Username: 'new-uuid', Permanent: true })
    expect(password.Password).toMatch(/[a-z]/)
    expect(password.Password).toMatch(/[A-Z]/)
    expect(password.Password).toMatch(/\d/)
    expect(password.Password.length).toBeGreaterThanOrEqual(12)
  })

  it('turns "already exists" into a conflict', async () => {
    const send = vi.fn().mockRejectedValueOnce(Object.assign(new Error('exists'), { name: 'UsernameExistsException' }))
    const accounts = createAppleAccounts({ userPoolId: 'ap-south-1_example', client: { send } as never })
    await expect(accounts.create({ email: 'member@example.com', name: null })).rejects.toBeInstanceOf(AppleAccountConflict)
  })

  it('checks a recorded username is still an enabled user', async () => {
    const active = accountsWith({ Users: [user('known')] })
    await expect(active.accounts.isActive('known')).resolves.toBe(true)
    const disabled = accountsWith({ Users: [user('known', { enabled: false })] })
    await expect(disabled.accounts.isActive('known')).resolves.toBe(false)
    const gone = accountsWith({ Users: [] })
    await expect(gone.accounts.isActive('known')).resolves.toBe(false)
  })
})
