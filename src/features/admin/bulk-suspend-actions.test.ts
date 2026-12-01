// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminUserSummary } from './repository'

const ADMIN = '44444444-4444-4444-8444-444444444444'
const OTHER_ADMIN = '55555555-5555-4555-8555-555555555555'
const MEMBER_1 = '11111111-1111-4111-8111-111111111111'
const MEMBER_2 = '22222222-2222-4222-8222-222222222222'
const SUSPENDED = '33333333-3333-4333-8333-333333333333'
const BROKEN = '66666666-6666-4666-8666-666666666666'
const MISSING = '77777777-7777-4777-8777-777777777777'

const mocks = vi.hoisted(() => ({
  allowed: true,
  users: new Map<string, unknown>(),
  setUserAccountStatus: vi.fn(),
  disableUser: vi.fn(),
  globalSignOut: vi.fn(),
  query: vi.fn(),
  revalidatePath: vi.fn(),
}))

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/lib/db/client', () => ({ query: mocks.query }))
vi.mock('./access', () => ({
  requirePlatformAdministratorUser: vi.fn(async () => {
    if (!mocks.allowed) throw new Error('admin_forbidden')
    return { id: ADMIN, cognitoSub: 'sub', email: null }
  }),
}))
const repository = vi.hoisted(() => ({
  getAdminUser: vi.fn(async (_adminId: string, id: string) => mocks.users.get(id) ?? null),
  listUserSignIns: vi.fn(async (_adminId: string, id: string) => [{ username: `user-${id}`, email: null, providerSubject: id }]),
  setUserAccountStatus: (...args: unknown[]) => mocks.setUserAccountStatus(...args),
  recordUserDeletionAudit: vi.fn(),
}))
vi.mock('./repository', () => ({ adminRepository: repository }))
// The real service with stand-ins underneath: the same per-account path as the single Suspend control.
vi.mock('./runtime-user-control-service', async () => {
  const { createAdminUserControlService } = await import('./user-control-service')
  return {
    runtimeAdminUserControlService: createAdminUserControlService({
      repository: repository as never,
      identityAdmin: {
        disableUser: (username: string) => mocks.disableUser(username),
        enableUser: vi.fn(),
        deleteUser: vi.fn(),
        globalSignOut: (username: string) => mocks.globalSignOut(username),
      },
    }),
  }
})

import { bulkSuspendAccountsAction } from './bulk-suspend-actions'

function user(id: string, overrides: Partial<AdminUserSummary> = {}): AdminUserSummary {
  return {
    id,
    fullName: 'Placeholder Member',
    slug: null,
    headline: null,
    email: null,
    cognitoSubject: null,
    status: 'active',
    isAdministrator: false,
    createdAt: '2026-11-30T10:00:00.000Z',
    updatedAt: '2026-11-30T10:00:00.000Z',
    loginMethods: 1,
    loginKinds: ['email'],
    ...overrides,
  } as AdminUserSummary
}

function form(ids: string[], reason = 'Many accounts made from one network in an hour.') {
  const data = new FormData()
  for (const id of ids) data.append('profileId', id)
  data.append('reason', reason)
  return data
}

const idle = { status: 'idle' as const, revision: 0, completed: 0 }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.allowed = true
  mocks.users = new Map<string, unknown>([
    [ADMIN, user(ADMIN, { isAdministrator: true })],
    [OTHER_ADMIN, user(OTHER_ADMIN, { isAdministrator: true })],
    [MEMBER_1, user(MEMBER_1)],
    [MEMBER_2, user(MEMBER_2)],
    [SUSPENDED, user(SUSPENDED, { status: 'suspended' })],
    [BROKEN, user(BROKEN)],
  ])
  mocks.setUserAccountStatus.mockResolvedValue(true)
  mocks.disableUser.mockImplementation(async (username: string) => {
    if (username === `user-${BROKEN}`) throw new Error('cognito down')
  })
  mocks.globalSignOut.mockResolvedValue(undefined)
  mocks.query.mockResolvedValue([])
})

describe('Suspend selected (rule 7)', () => {
  it('is for platform administrators with admin MFA only', async () => {
    mocks.allowed = false
    expect(await bulkSuspendAccountsAction(idle, form([MEMBER_1]))).toMatchObject({ status: 'error', revision: 1 })
    expect(repository.getAdminUser).not.toHaveBeenCalled()
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('needs a reason of 10 to 2,000 characters and 1 to 100 account ids', async () => {
    expect(await bulkSuspendAccountsAction(idle, form([MEMBER_1], 'spam'))).toMatchObject({ status: 'error', fieldErrors: { reason: 'Add a clear reason of at least 10 characters.' } })
    expect(await bulkSuspendAccountsAction(idle, form([MEMBER_1], 'x'.repeat(2001)))).toMatchObject({ status: 'error', fieldErrors: { reason: expect.any(String) } })
    expect(await bulkSuspendAccountsAction(idle, form([]))).toMatchObject({ status: 'error', fieldErrors: { profileIds: 'Select at least one account.' } })
    expect(await bulkSuspendAccountsAction(idle, form(['not-a-uuid']))).toMatchObject({ status: 'error', fieldErrors: { profileIds: expect.any(String) } })
    const tooMany = Array.from({ length: 101 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`)
    expect(await bulkSuspendAccountsAction(idle, form(tooMany))).toMatchObject({ status: 'error', fieldErrors: { profileIds: 'Select at most 100 accounts at a time.' } })
    expect(repository.getAdminUser).not.toHaveBeenCalled()
    expect(mocks.setUserAccountStatus).not.toHaveBeenCalled()
  })

  it('suspends each account through the single-suspend service, refusing administrators and self, and audits the batch', async () => {
    const result = await bulkSuspendAccountsAction(idle, form([MEMBER_1, ADMIN, OTHER_ADMIN, SUSPENDED, MEMBER_2, MEMBER_1]))
    expect(result).toMatchObject({
      status: 'done',
      revision: 1,
      completed: 1,
      outcome: { requested: 5, suspended: 2, skippedAdmin: 2, alreadySuspended: 1, failed: 0, failures: [] },
      message: '2 suspended, 1 already suspended, 2 skipped (administrators).',
    })
    // Per account: the database status with its account.suspended audit row, then every sign-in off and signed out.
    expect(mocks.setUserAccountStatus.mock.calls).toEqual([
      [ADMIN, MEMBER_1, 'suspended', 'Many accounts made from one network in an hour.'],
      [ADMIN, MEMBER_2, 'suspended', 'Many accounts made from one network in an hour.'],
    ])
    expect(mocks.disableUser.mock.calls.map(([username]) => username)).toEqual([`user-${MEMBER_1}`, `user-${MEMBER_2}`])
    expect(mocks.globalSignOut).toHaveBeenCalledTimes(2)

    expect(mocks.query).toHaveBeenCalledTimes(1)
    const [sql, values] = mocks.query.mock.calls[0]!
    expect(sql).toContain('insert into public.audit_events')
    expect(values.slice(0, 3)).toEqual([ADMIN, 'account.bulk_suspended', 'user_account_batch'])
    expect(JSON.parse(values[4])).toMatchObject({
      count: 5,
      reason: 'Many accounts made from one network in an hour.',
      ids: [MEMBER_1, ADMIN, OTHER_ADMIN, SUSPENDED, MEMBER_2],
      suspended: 2,
      actorRole: 'platform_admin',
      section: 'users',
    })
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/admin/users/linked')
  })

  it('reports a partial failure by account and carries on with the rest', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mocks.setUserAccountStatus.mockImplementation(async (_admin: string, id: string) => {
      if (id === MEMBER_2) throw new Error('connection reset')
      return true
    })
    const result = await bulkSuspendAccountsAction(idle, form([BROKEN, MEMBER_2, MISSING, MEMBER_1]))
    expect(result).toMatchObject({
      status: 'done',
      outcome: {
        requested: 4,
        suspended: 1,
        failed: 3,
        failures: [
          { id: BROKEN, reason: 'sign_out_incomplete' },
          { id: MEMBER_2, reason: 'error' },
          { id: MISSING, reason: 'not_found' },
        ],
      },
    })
    expect(JSON.parse(mocks.query.mock.calls[0]![1][4])).toMatchObject({ count: 4, suspended: 1, failed: 3 })
    error.mockRestore()
  })

  it('still returns the outcome when the batch audit row cannot be written', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mocks.query.mockRejectedValueOnce(Object.assign(new Error('down'), { code: '08006' }))
    expect(await bulkSuspendAccountsAction(idle, form([MEMBER_1]))).toMatchObject({ status: 'done', outcome: { suspended: 1 } })
    expect(error).toHaveBeenCalledWith('[admin_bulk_suspend_audit_failed]', { code: '08006' })
    error.mockRestore()
  })
})
