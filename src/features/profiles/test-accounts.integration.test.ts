import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createAdminRepository } from '@/features/admin/repository'
import { createCommunityRepository } from '@/features/community/repository'
import { createAdminCountryRepository } from '@/features/countries/admin-country-repository'
import { DECLINED_REQUEST_SUGGESTION_WINDOW, RECOMMENDATION_WEIGHTS } from '@/features/network/recommendations'
import { createPeopleCandidateRepository } from '@/features/ranking/people-candidates'
import { createSearchRepository } from '@/features/search/search-repository'
import { getMemberNumbers } from '@/features/site-settings/queries'
import { createPrivacyPreferences } from './privacy-preferences'
import { createProfileRepository, listSearchIndexableProfiles } from './repository'
import { createTestAccountFlagProbe, TestAccountFlagMissingError } from './test-account-flag'

/**
 * Test / tutorial accounts (migration 0125) against the real schema (PGlite, every migration): a flagged account is
 * left out of every place other members discover people, while it still finds itself and its owner role still
 * counts in its own community. And before 0125 (a release ahead of the database) nothing breaks and nobody is hidden.
 * Placeholder data only.
 */
type Row = Record<string, unknown>

describe('with migration 0125', () => {
  let db: TestDatabase
  let sequence = 0
  const run = (text: string, values?: readonly unknown[]) => db.query(text, values) as Promise<Row[]>
  // The real probe, against this database: the column is there.
  const flagReady = () => probe.ready()
  let probe: ReturnType<typeof createTestAccountFlagProbe>

  beforeAll(async () => {
    db = await createTestDatabase()
    await db.query(`alter table public.profiles drop constraint if exists profiles_completed_identity_check`)
    probe = createTestAccountFlagProbe({ query: run })
  }, 120_000)

  afterAll(async () => {
    await db?.close()
  })

  beforeEach(async () => {
    for (const table of ['audit_events', 'people_suggestions', 'search_documents', 'member_preferences', 'community_group_memberships', 'community_groups', 'connections', 'user_roles', 'maritime_profiles', 'profiles']) {
      await db.query(`delete from public.${table}`)
    }
  })

  async function member(name: string, extra: { roleKey?: string; testAccount?: boolean; admin?: boolean; country?: string } = {}) {
    sequence += 1
    const rows = await run(
      `insert into public.profiles (id, full_name, slug, onboarding_completed_at, profile_type, headline, role_key, country_of_residence)
       values (gen_random_uuid(), $1, $2, now(), 'seafarer', 'Placeholder headline', $3, $4) returning id`,
      [name, `placeholder-${sequence}`, extra.roleKey ?? null, extra.country ?? null],
    )
    const id = String(rows[0]!.id)
    if (extra.testAccount) await run(`update public.profiles set is_test_account = true where id = $1`, [id])
    if (extra.admin) await run(`insert into public.user_roles (user_id, role) values ($1, 'administrator')`, [id])
    return id
  }

  async function connect(a: string, b: string) {
    const [low, high] = a < b ? [a, b] : [b, a]
    await run(`insert into public.connections (user_low_id, user_high_id, requested_by, status) values ($1, $2, $1, 'accepted')`, [low, high])
  }

  const profiles = () => createProfileRepository({ query: run as never, testAccountFlagReady: flagReady })

  it('the probe finds the column', async () => {
    expect(await probe.ready()).toBe(true)
  })

  it('Network search and the @-mention / photo-tag pickers never find a test / tutorial account', async () => {
    const viewer = await member('Placeholder Viewer')
    const real = await member('Alpha Placeholder')
    const tutorial = await member('Alpha Placeholder (Tutorial)', { testAccount: true })
    const found = await profiles().getDiscoveryCandidates({ viewerProfileId: viewer, limit: 20, searchQuery: 'alpha' })
    expect(found.map((profile) => profile.id)).toEqual([real])
    const browsing = await profiles().getDiscoveryCandidates({ viewerProfileId: viewer, limit: 20 })
    expect(browsing.map((profile) => profile.id)).toContain(real)
    expect(browsing.map((profile) => profile.id)).not.toContain(tutorial)
  })

  it('the search page and dropdown leave it out of People, but the account still finds itself', async () => {
    const viewer = await member('Placeholder Viewer')
    await member('Bravo Placeholder')
    const tutorial = await member('Bravo Tutorial', { testAccount: true })
    const search = createSearchRepository({ transaction: (work) => work(run as never), testAccountFlagReady: flagReady })
    const names = async (viewerId: string) => (await search.search({ viewerId, query: 'bravo', limits: { person: 5 } }))
      .filter((hit) => hit.kind === 'person').map((hit) => hit.name)
    expect(await names(viewer)).toEqual(['Bravo Placeholder'])
    expect((await names(tutorial)).sort()).toEqual(['Bravo Placeholder', 'Bravo Tutorial'])
  })

  it('People you may know (live and precomputed) and "People similar to" never suggest it', async () => {
    const viewer = await member('Placeholder Viewer', { roleKey: 'second_officer' })
    const friend = await member('Placeholder Friend')
    const real = await member('Placeholder Stranger', { roleKey: 'second_officer' })
    const tutorial = await member('Placeholder Tutorial', { roleKey: 'second_officer', testAccount: true })
    await connect(viewer, friend)
    await connect(friend, real)
    await connect(friend, tutorial)

    const live = await profiles().getPeopleSuggestions({
      viewerProfileId: viewer, limit: 20, weights: RECOMMENDATION_WEIGHTS, declinedRequestWindow: DECLINED_REQUEST_SUGGESTION_WINDOW, roundG: true,
    })
    expect(live.map((profile) => profile.id)).toContain(real)
    expect(live.map((profile) => profile.id)).not.toContain(tutorial)

    const candidates = createPeopleCandidateRepository({ query: run, testAccountFlagReady: flagReady })
    const computed = (await candidates.listCandidates(viewer)).map((candidate) => candidate.candidateId)
    expect(computed).toContain(real)
    expect(computed).not.toContain(tutorial)

    // A row stored before the account was flagged is re-checked when read.
    await candidates.replaceSuggestions(viewer, [
      { candidateId: real, score: 1, primarySource: 'mutual', reasons: [] },
      { candidateId: tutorial, score: 2, primarySource: 'mutual', reasons: [] },
    ])
    expect((await candidates.listStored(viewer, { limit: 10 })).map((row) => row.candidateId)).toEqual([real])

    const subject = await member('Placeholder Subject', { roleKey: 'second_officer' })
    const similar = await candidates.listSimilarTo(viewer, subject, 10)
    expect(similar).toContain(real)
    expect(similar).not.toContain(tutorial)
  })

  it('stays out of the sitemap and carries noindex even when its own setting allows search engines', async () => {
    const real = await member('Placeholder Listed')
    const tutorial = await member('Placeholder Tutorial', { testAccount: true })
    await run(`insert into public.member_preferences (profile_id, allow_search_indexing) values ($1, true), ($2, true)`, [real, tutorial])
    const listed = await listSearchIndexableProfiles(100, run, flagReady)
    expect(listed.map((entry) => entry.slug)).toHaveLength(1)
    const preferences = createPrivacyPreferences({ query: run, testAccountFlagReady: flagReady })
    expect(await preferences.allowsSearchIndexing(real)).toBe(true)
    expect(await preferences.allowsSearchIndexing(tutorial)).toBe(false)
  })

  it('is not counted on the About page or in Admin › Countries', async () => {
    const admin = await member('Placeholder Admin', { admin: true, country: 'IN' })
    await member('Placeholder Member', { country: 'IN' })
    await member('Placeholder Tutorial', { testAccount: true, country: 'IN' })
    const numbers = await getMemberNumbers({ enabled: true, members: true, organizations: false, courses: false }, run, flagReady)
    expect(numbers).toEqual([{ key: 'members', value: 2, label: 'members' }])

    const countries = createAdminCountryRepository({
      query: run as never, isPlatformAdministrator: async () => true, countrySchemaReady: async () => true, testAccountFlagReady: flagReady,
    })
    const india = (await countries.listCountryStats(admin)).find((row) => row.code === 'IN')
    expect(india?.registered).toBe(2)
    expect((await countries.getCountryDetail(admin, 'IN')).totals.registered).toBe(2)
  })

  it('is left out of community member lists, search and counts unless it runs the community', async () => {
    const owner = await member('Placeholder Owner (Tutorial)', { testAccount: true })
    const real = await member('Placeholder Crew')
    const tutorial = await member('Placeholder Crew (Test)', { testAccount: true })
    const viewer = await member('Placeholder Viewer')
    const [group] = await run(`insert into public.community_groups (name, slug, created_by) values ('Placeholder Group', 'placeholder-group', $1) returning id`, [owner])
    const groupId = String(group!.id)
    await run(
      `insert into public.community_group_memberships (group_id, profile_id, role, status, joined_at)
       values ($1, $2, 'owner', 'active', now()), ($1, $3, 'member', 'active', now()), ($1, $4, 'member', 'active', now())`,
      [groupId, owner, real, tutorial],
    )
    const communities = createCommunityRepository({ query: run as never, testAccountFlagReady: flagReady })
    expect((await communities.listMembers(groupId)).map((entry) => entry.profileId).sort()).toEqual([owner, real].sort())
    expect((await communities.listMembers(groupId, { search: 'crew' })).map((entry) => entry.profileId)).toEqual([real])
    expect((await communities.listMembers(groupId, { adminsOnly: true })).map((entry) => entry.profileId)).toEqual([owner])
    expect((await communities.getById(viewer, groupId))?.memberCount).toBe(2)
  })

  it('Admin › Users: only a platform administrator sets it; it is audited and clears stored suggestions', async () => {
    const admin = await member('Placeholder Admin', { admin: true })
    const target = await member('Placeholder Tutorial')
    const other = await member('Placeholder Other')
    await run(`insert into public.people_suggestions (viewer_id, candidate_id, score, primary_source, reasons) values ($1, $2, 1, 'mutual', '[]'::jsonb)`, [other, target])
    const adminRepository = createAdminRepository({ query: run, transaction: async (work) => work(run), countrySchemaReady: async () => true, testAccountFlagReady: flagReady })

    await expect(adminRepository.setUserTestAccount(other, target, true, 'Placeholder reason')).rejects.toThrow('admin_forbidden')
    expect(await adminRepository.setUserTestAccount(admin, target, true, '  Records tutorials  ')).toBe(true)
    expect((await adminRepository.getAdminUser(admin, target))?.isTestAccount).toBe(true)
    expect(await run(`select candidate_id from public.people_suggestions where candidate_id = $1`, [target])).toEqual([])
    // Setting it again changes nothing and writes nothing.
    expect(await adminRepository.setUserTestAccount(admin, target, true, 'Placeholder reason')).toBe(false)
    expect(await adminRepository.setUserTestAccount(admin, target, false, 'Placeholder reason')).toBe(true)
    expect((await adminRepository.getAdminUser(admin, target))?.isTestAccount).toBe(false)

    const audit = await run(`select actor_id, action, target_type, target_id, metadata from public.audit_events order by created_at, action desc`)
    expect(audit).toEqual([
      { actor_id: admin, action: 'account.marked_as_test', target_type: 'user_account', target_id: target, metadata: { reason: 'Records tutorials', previousTestAccount: false, testAccount: true } },
      { actor_id: admin, action: 'account.unmarked_as_test', target_type: 'user_account', target_id: target, metadata: { reason: 'Placeholder reason', previousTestAccount: true, testAccount: false } },
    ])
    expect((await adminRepository.listUserAccountHistory(admin, target, 10)).map((event) => event.action).sort()).toEqual(['account.marked_as_test', 'account.unmarked_as_test'])

    await run(`update public.profiles set account_status = 'deletion_requested' where id = $1`, [other])
    await expect(adminRepository.setUserTestAccount(admin, other, true, 'Placeholder reason')).rejects.toThrow('admin_user_deleted')
  })
})

describe('before migration 0125 (a release ahead of the database)', () => {
  let db: TestDatabase
  const run = (text: string, values?: readonly unknown[]) => db.query(text, values) as Promise<Row[]>
  let probe: ReturnType<typeof createTestAccountFlagProbe>

  beforeAll(async () => {
    db = await createTestDatabase({ skipMigrations: ['0125_test_accounts.sql'] })
    await db.query(`alter table public.profiles drop constraint if exists profiles_completed_identity_check`)
    probe = createTestAccountFlagProbe({ query: run })
  }, 120_000)

  afterAll(async () => {
    await db?.close()
  })

  it('hides nobody, breaks nothing, and the admin switch says the update is missing', async () => {
    expect(await probe.ready()).toBe(false)
    const flagReady = () => probe.ready()
    const rows = await run(
      `insert into public.profiles (id, full_name, slug, onboarding_completed_at, profile_type, headline)
       values (gen_random_uuid(), 'Placeholder Viewer', 'placeholder-viewer', now(), 'seafarer', 'Placeholder headline'),
              (gen_random_uuid(), 'Alpha Placeholder', 'placeholder-sachin', now(), 'seafarer', 'Placeholder headline')
       returning id, slug`,
    )
    const viewer = String(rows.find((row) => row.slug === 'placeholder-viewer')!.id)
    const other = String(rows.find((row) => row.slug === 'placeholder-sachin')!.id)
    await run(`insert into public.user_roles (user_id, role) values ($1, 'administrator')`, [viewer])

    const found = await createProfileRepository({ query: run as never, testAccountFlagReady: flagReady })
      .getDiscoveryCandidates({ viewerProfileId: viewer, limit: 10, searchQuery: 'alpha' })
    expect(found.map((profile) => profile.id)).toEqual([other])
    const search = createSearchRepository({ transaction: (work) => work(run as never), testAccountFlagReady: flagReady })
    expect((await search.search({ viewerId: viewer, query: 'alpha', limits: { person: 5 } })).map((hit) => hit.id)).toEqual([other])
    expect(await createPeopleCandidateRepository({ query: run, testAccountFlagReady: flagReady }).listCandidates(viewer)).toEqual([])
    expect(await listSearchIndexableProfiles(10, run, flagReady)).toEqual([])
    expect(await getMemberNumbers({ enabled: true, members: true, organizations: false, courses: false }, run, flagReady))
      .toEqual([{ key: 'members', value: 2, label: 'members' }])

    const adminRepository = createAdminRepository({ query: run, transaction: async (work) => work(run), countrySchemaReady: async () => true, testAccountFlagReady: flagReady })
    expect((await adminRepository.getAdminUser(viewer, other))?.isTestAccount).toBe(false)
    await expect(adminRepository.setUserTestAccount(viewer, other, true, 'Placeholder reason')).rejects.toBeInstanceOf(TestAccountFlagMissingError)
  })
})
