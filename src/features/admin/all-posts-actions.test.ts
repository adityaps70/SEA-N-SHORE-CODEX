import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  class AwsAuthenticationRequiredError extends Error {
    constructor() {
      super('authentication_required')
      this.name = 'AwsAuthenticationRequiredError'
    }
  }
  return {
    AwsAuthenticationRequiredError,
    requireAwsUser: vi.fn(),
    requireAccess: vi.fn(),
    moderateContent: vi.fn(),
    revalidatePath: vi.fn(),
  }
})

// Round 15: admin server actions require a session that answered an authenticator app.
const adminMfa = vi.hoisted(() => ({
  isPlatformAdministrator: vi.fn(async (userId: string) => { void userId; return true }),
  getCurrentMfaStatus: vi.fn(async (): Promise<unknown> => ({ kind: 'eligible', enabled: true, email: 'admin@example.com', hostedSession: false })),
}))
vi.mock('@/features/auth/mfa-status', () => ({ getCurrentMfaStatus: adminMfa.getCurrentMfaStatus }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/features/auth/aws-queries', () => ({
  requireAwsUser: mocks.requireAwsUser,
  AwsAuthenticationRequiredError: mocks.AwsAuthenticationRequiredError,
}))
vi.mock('./repository', () => ({
  adminRepository: { isPlatformAdministrator: adminMfa.isPlatformAdministrator, moderateContent: mocks.moderateContent },
}))
vi.mock('./all-posts/repository', () => ({ allPostsRepository: { requireAccess: mocks.requireAccess } }))

import { removePostFromAllPosts } from './all-posts-actions'
import { ADMIN_MFA_REQUIRED_MESSAGE } from './mfa-gate'

const postId = '22222222-2222-4222-8222-222222222222'

describe('Admin › All posts › removePostFromAllPosts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAwsUser.mockResolvedValue({ id: 'admin-1' })
    mocks.requireAccess.mockResolvedValue({ kind: 'platform' })
    mocks.moderateContent.mockResolvedValue(undefined)
  })

  it('removes through the Moderation remove path with the reason as the moderation note', async () => {
    await expect(removePostFromAllPosts({ postId, reason: '  Placeholder scam link.  ' })).resolves.toEqual({ ok: true })

    expect(mocks.requireAccess).toHaveBeenCalledWith('admin-1', 'act')
    expect(mocks.moderateContent).toHaveBeenCalledWith(
      'admin-1',
      { targetType: 'post', targetId: postId, action: 'remove', note: 'Placeholder scam link.' },
      { via: 'all_posts' },
    )
    for (const path of ['/admin', '/admin/posts', '/admin/moderation', '/admin/deleted-content', '/home']) {
      expect(mocks.revalidatePath).toHaveBeenCalledWith(path)
    }
    expect(mocks.revalidatePath).toHaveBeenCalledWith('/posts/[id]', 'page')
  })

  it('needs a reason, as Moderation does, and a real post id', async () => {
    await expect(removePostFromAllPosts({ postId, reason: '   ' })).resolves.toEqual({ ok: false, error: 'Add a moderation note for this action.' })
    await expect(removePostFromAllPosts({ postId, reason: 'x'.repeat(4001) })).resolves.toMatchObject({ ok: false })
    await expect(removePostFromAllPosts({ postId: 'not-a-post', reason: 'Placeholder.' })).resolves.toMatchObject({ ok: false })
    expect(mocks.requireAwsUser).not.toHaveBeenCalled()
    expect(mocks.moderateContent).not.toHaveBeenCalled()
  })

  it('needs a signed-in session', async () => {
    mocks.requireAwsUser.mockRejectedValueOnce(new mocks.AwsAuthenticationRequiredError())
    await expect(removePostFromAllPosts({ postId, reason: 'Placeholder.' })).resolves.toEqual({ ok: false, error: 'Your session has expired. Sign in again and retry.' })
    expect(mocks.requireAccess).not.toHaveBeenCalled()
    expect(mocks.moderateContent).not.toHaveBeenCalled()
  })

  it('checks the permission on the server before anything else', async () => {
    mocks.requireAccess.mockRejectedValueOnce(new Error('admin_forbidden'))
    await expect(removePostFromAllPosts({ postId, reason: 'Placeholder.' })).resolves.toEqual({ ok: false, error: 'You do not have permission to remove posts here.' })
    expect(adminMfa.getCurrentMfaStatus).not.toHaveBeenCalled()
    expect(mocks.moderateContent).not.toHaveBeenCalled()
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })

  it('refuses an administrator whose session has not answered an authenticator app', async () => {
    adminMfa.getCurrentMfaStatus.mockResolvedValueOnce({ kind: 'eligible', enabled: true, email: 'admin@example.com', hostedSession: true })
    await expect(removePostFromAllPosts({ postId, reason: 'Placeholder.' })).resolves.toEqual({ ok: false, error: ADMIN_MFA_REQUIRED_MESSAGE })
    expect(mocks.moderateContent).not.toHaveBeenCalled()
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })

  it.each([
    ['admin_forbidden', 'You do not have permission to remove posts here.'],
    ['moderation_out_of_scope', 'This post is not in your countries. A Sea N Shore administrator handles it.'],
    ['moderation_target_not_found', 'This post is no longer available.'],
    ['all_posts_already_removed', 'This post has already been removed. It is in Deleted content.'],
    ['connection reset', 'The post could not be removed. Please try again.'],
  ])('answers %s from the repository in plain words', async (code, error) => {
    mocks.moderateContent.mockRejectedValueOnce(new Error(code))
    await expect(removePostFromAllPosts({ postId, reason: 'Placeholder.' })).resolves.toEqual({ ok: false, error })
    expect(mocks.revalidatePath).not.toHaveBeenCalled()
  })
})
