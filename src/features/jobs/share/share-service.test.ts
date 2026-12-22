import { describe, expect, it, vi } from 'vitest'
import { createJobShareService } from './share-service'
import type { JobShareRepository, ShareGrants, ShareJobRecord } from './share-repository'

const POSTER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const ADMIN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const MEMBER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const JOB = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'

function service(input: { job?: Partial<ShareJobRecord> | null; grants?: Record<string, ShareGrants>; admins?: string[] }) {
  const job = input.job === null ? null : ({ id: JOB, live: true, companyId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', createdByUserId: POSTER, ...input.job } as ShareJobRecord)
  const repository = {
    getJob: vi.fn(async () => job),
    grants: vi.fn(async (viewerId: string) => input.grants?.[viewerId] ?? { ownPersonalJob: false, organizationHiringRole: false }),
  } as unknown as JobShareRepository
  return createJobShareService({
    repository,
    isPlatformAdmin: async (profileId) => (input.admins ?? []).includes(profileId),
    loadSettings: vi.fn(),
    siteUrl: () => 'http://localhost:3000',
    render: vi.fn(),
    loadMedia: vi.fn(),
    putMedia: vi.fn(),
    createPost: vi.fn(),
  })
}

describe('job share standing (the job page panel label)', () => {
  it("is 'manager' for a manager of the posting organization, even when also a platform admin", async () => {
    const grants = { [POSTER]: { ownPersonalJob: false, organizationHiringRole: true } }
    expect(await service({ grants }).shareStanding(POSTER, JOB)).toBe('manager')
    expect(await service({ grants, admins: [POSTER] }).shareStanding(POSTER, JOB)).toBe('manager')
  })

  it("is 'manager' for the poster of a personal job", async () => {
    const grants = { [POSTER]: { ownPersonalJob: true, organizationHiringRole: false } }
    expect(await service({ job: { companyId: null }, grants }).shareStanding(POSTER, JOB)).toBe('manager')
  })

  it("is 'admin' for a platform admin who neither posted nor manages the job", async () => {
    expect(await service({ admins: [ADMIN] }).shareStanding(ADMIN, JOB)).toBe('admin')
  })

  it('is null for other members, and for a job that is not live or does not exist', async () => {
    expect(await service({}).shareStanding(MEMBER, JOB)).toBeNull()
    expect(await service({ job: { live: false }, admins: [ADMIN] }).shareStanding(ADMIN, JOB)).toBeNull()
    expect(await service({ job: null, admins: [ADMIN] }).shareStanding(ADMIN, JOB)).toBeNull()
  })
})
