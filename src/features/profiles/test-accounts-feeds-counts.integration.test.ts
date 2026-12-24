import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createAdminRepository } from '@/features/admin/repository'
import { createSignupReviewRepository } from '@/features/admin/signup-review'
import { createSignupSpikeRepository } from '@/features/admin/signup-spike'
import { createCommunityRepository } from '@/features/community/repository'
import { adminFiltersReportStatements } from '@/features/countries/admin-filters-report-sql'
import { createFeedRepository } from '@/features/feed/repository'
import { createHashtagRepository } from '@/features/hashtags/repository'
import { createFeedCandidateRepository } from '@/features/ranking/feed-candidates'
import { createRankingHealth } from '@/features/ranking/health'
import { createOnlinePeakSweep } from '@/features/ranking/online-peak-sweep'
import { createSearchRepository } from '@/features/search/search-repository'
import { createSignalsRepository } from '@/features/signals/repository'
import { createTestAccountFlagProbe } from './test-account-flag'

/**
 * Test / tutorial accounts (migration 0125), owner decisions of Dec 2026, against the real schema (PGlite):
 * - their posts stay out of other members' feeds (Recent, community and hashtag feeds, Top for you and its digest,
 *   the "new posts" count, search), while the author still sees them and a direct link still opens them;
 * - admin report and analytics totals leave them out (sign-up spike, online peak, admin dashboard posts, ranking
 *   metrics and health, community pending counts, the admin filters report), while the moderation lists (Admin ›
 *   Users, the sign-up review, a community's pending requests) still show them;
 * - before 0125 every one of these works and counts everyone.
 * Placeholder data only.
 */
type Row = Record<string, unknown>

function fixtures(getDb: () => TestDatabase) {
  let sequence = 0
  const run = (text: string, values?: readonly unknown[]) => getDb().query(text, values) as Promise<Row[]>

  async function member(name: string, extra: { testAccount?: boolean; admin?: boolean; country?: string } = {}) {
    sequence += 1
    const rows = await run(
      `insert into public.profiles (id, full_name, slug, onboarding_completed_at, profile_type, headline, country_of_residence)
       values (gen_random_uuid(), $1, $2, now(), 'seafarer', 'Placeholder headline', $3) returning id`,
      [name, `placeholder-feed-${sequence}`, extra.country ?? null],
    )
    const id = String(rows[0]!.id)
    if (extra.testAccount) await run(`update public.profiles set is_test_account = true where id = $1`, [id])
    if (extra.admin) await run(`insert into public.user_roles (user_id, role) values ($1, 'administrator')`, [id])
    return id
  }

  async function post(authorId: string, body: string, groupId: string | null = null) {
    const rows = await run(
      `insert into public.posts (id, author_id, category, body, post_type, audience, group_id)
       values (gen_random_uuid(), $1, 'technical_discussion', $2, 'standard', 'anyone', $3) returning id`,
      [authorId, body, groupId],
    )
    return String(rows[0]!.id)
  }

  async function group(ownerId: string) {
    sequence += 1
    const rows = await run(
      `insert into public.community_groups (name, slug, visibility, description, created_by)
       values ('Placeholder Group', $1, 'public', 'Placeholder description', $2) returning id`,
      [`placeholder-group-${sequence}`, ownerId],
    )
    const id = String(rows[0]!.id)
    await join(id, ownerId, 'active', 'owner')
    return id
  }

  async function join(groupId: string, profileId: string, status: 'active' | 'pending', role = 'member') {
    await run(
      `insert into public.community_group_memberships (group_id, profile_id, role, status) values ($1, $2, $3, $4)`,
      [groupId, profileId, role, status],
    )
  }

  async function session(profileId: string) {
    sequence += 1
    await run(
      `insert into public.auth_sessions (profile_id, token_origin_hash, last_seen_at) values ($1, $2, now())`,
      [profileId, sequence.toString(16).padStart(64, '0')],
    )
  }

  async function clear() {
    for (const table of [
      'audit_events', 'post_impressions', 'search_queries', 'ranking_metrics_daily', 'auth_sessions', 'search_documents',
      'post_hashtags', 'hashtags', 'posts', 'community_group_memberships', 'community_groups', 'follows', 'user_roles', 'profiles',
    ]) {
      await run(`delete from public.${table}`)
    }
  }

  return { run, member, post, group, join, session, clear }
}

describe('with migration 0125', () => {
  let db: TestDatabase
  const f = fixtures(() => db)
  const { run } = f
  let probe: ReturnType<typeof createTestAccountFlagProbe>
  const flagReady = () => probe.ready()

  beforeAll(async () => {
    db = await createTestDatabase()
    await db.query(`alter table public.profiles drop constraint if exists profiles_completed_identity_check`)
    probe = createTestAccountFlagProbe({ query: run })
  }, 120_000)

  afterAll(async () => {
    await db?.close()
  })

  beforeEach(async () => {
    await f.clear()
  })

  const feed = () => createFeedRepository({ query: run, testAccountFlagReady: flagReady })

  it('keeps its posts out of other members\' Recent, community and hashtag feeds; the author still sees them', async () => {
    const viewer = await f.member('Placeholder Viewer')
    const author = await f.member('Placeholder Author')
    const tutorial = await f.member('Placeholder Tutorial', { testAccount: true })
    const realPost = await f.post(author, 'Placeholder real post #fixturetag')
    const tutorialPost = await f.post(tutorial, 'Placeholder tutorial post #fixturetag')
    const groupId = await f.group(author)
    await f.join(groupId, viewer, 'active')
    await f.join(groupId, tutorial, 'active')
    const realGroupPost = await f.post(author, 'Placeholder group post', groupId)
    const tutorialGroupPost = await f.post(tutorial, 'Placeholder tutorial group post', groupId)

    const ids = async (viewerId: string, lookup: { groupId?: string; hashtag?: string; applyMutes?: boolean } = {}) =>
      (await feed().listFeedRows({ viewerProfileId: viewerId, limit: 50, ...lookup })).map((row) => row.id)

    const recent = await ids(viewer, { applyMutes: true })
    expect(recent).toEqual(expect.arrayContaining([realPost, realGroupPost]))
    expect(recent).not.toContain(tutorialPost)
    expect(recent).not.toContain(tutorialGroupPost)
    expect(await ids(viewer, { groupId })).toEqual(expect.arrayContaining([realGroupPost]))
    expect(await ids(viewer, { groupId })).not.toContain(tutorialGroupPost)
    expect(await ids(viewer, { hashtag: 'fixturetag' })).toEqual([realPost])
    // The tag's post counts match its feed (the suggestions list is ordered by them).
    const hashtags = createHashtagRepository({ query: run, testAccountFlagReady: flagReady })
    await run(`insert into public.hashtags (tag) values ('fixturetag') on conflict do nothing`)
    await run(`insert into public.post_hashtags (post_id, hashtag_id) select p.id, h.id from public.posts p, public.hashtags h
      where h.tag = 'fixturetag' and p.id = any($1::uuid[]) on conflict do nothing`, [[realPost, tutorialPost]])
    expect((await hashtags.searchHashtags('fixturetag')).find((entry) => entry.tag === 'fixturetag')?.postCount).toBe(1)
    expect((await hashtags.getHashtagSummary('fixturetag'))?.postCount).toBe(1)

    // The author's own feed still shows their posts.
    expect(await ids(tutorial)).toEqual(expect.arrayContaining([tutorialPost, tutorialGroupPost, realPost]))
    expect(await ids(tutorial, { hashtag: 'fixturetag' })).toEqual(expect.arrayContaining([realPost, tutorialPost]))
  })

  it('keeps its posts out of Top for you (and the stored session it is hydrated from) and the "new posts" count', async () => {
    const viewer = await f.member('Placeholder Viewer')
    const author = await f.member('Placeholder Author')
    const tutorial = await f.member('Placeholder Tutorial', { testAccount: true })
    await run(`insert into public.follows (follower_id, following_id) values ($1, $2), ($1, $3)`, [viewer, author, tutorial])
    const since = new Date(Date.now() - 60_000)
    const realPost = await f.post(author, 'Placeholder real post')
    const tutorialPost = await f.post(tutorial, 'Placeholder tutorial post')

    const candidates = createFeedCandidateRepository({ query: run, testAccountFlagReady: flagReady })
    for (const mode of ['network', 'explore'] as const) {
      const seen = (await candidates.listCandidates({ viewerId: viewer, windowDays: 30, mode })).map((row) => row.id)
      expect(seen, mode).not.toContain(tutorialPost)
      if (mode === 'network') expect(seen).toContain(realPost)
    }
    expect(await candidates.countNewPosts(viewer, since)).toBe(1)
    const own = (await candidates.listCandidates({ viewerId: tutorial, windowDays: 30, mode: 'network' })).map((row) => row.id)
    expect(own).toContain(tutorialPost)

    // A session snapshot stored before the account was flagged is re-checked when the page is loaded.
    expect((await feed().listRowsByIds(viewer, [realPost, tutorialPost])).map((row) => row.id)).toEqual([realPost])
    expect((await feed().listRowsByIds(tutorial, [tutorialPost])).map((row) => row.id)).toEqual([tutorialPost])
  })

  it('a direct link to its post still opens, and its profile activity still lists it', async () => {
    const viewer = await f.member('Placeholder Viewer')
    const tutorial = await f.member('Placeholder Tutorial', { testAccount: true })
    const tutorialPost = await f.post(tutorial, 'Placeholder tutorial post')
    expect((await feed().getPostRow(viewer, tutorialPost))?.id).toBe(tutorialPost)
    expect((await feed().listAuthorRows({ viewerProfileId: viewer, authorProfileId: tutorial })).map((row) => row.id)).toEqual([tutorialPost])
  })

  it('search leaves its posts out for others but not for the author', async () => {
    const viewer = await f.member('Placeholder Viewer')
    const author = await f.member('Placeholder Author')
    const tutorial = await f.member('Placeholder Tutorial', { testAccount: true })
    const realPost = await f.post(author, 'Fixturequery real post')
    const tutorialPost = await f.post(tutorial, 'Fixturequery tutorial post')
    const search = createSearchRepository({ transaction: (work) => work(run as never), testAccountFlagReady: flagReady })
    const posts = async (viewerId: string) => (await search.search({ viewerId, query: 'fixturequery', limits: { post: 10 } }))
      .filter((hit) => hit.kind === 'post').map((hit) => hit.id)
    expect(await posts(viewer)).toEqual([realPost])
    expect((await posts(tutorial)).sort()).toEqual([realPost, tutorialPost].sort())
  })

  it('a community\'s recent-post and pending counts leave it out; the pending requests list still shows it', async () => {
    const owner = await f.member('Placeholder Owner', { admin: true })
    const groupId = await f.group(owner)
    const real = await f.member('Placeholder Applicant')
    const tutorial = await f.member('Placeholder Tutorial', { testAccount: true })
    await f.join(groupId, real, 'pending')
    await f.join(groupId, tutorial, 'pending')
    await f.post(owner, 'Placeholder group post', groupId)
    await f.post(tutorial, 'Placeholder tutorial group post', groupId)

    const community = createCommunityRepository({ query: run, testAccountFlagReady: flagReady })
    expect(await community.countPendingRequests(groupId)).toBe(1)
    expect((await community.listPendingRequests(groupId)).map((entry) => entry.profileId).sort()).toEqual([real, tutorial].sort())
    const admin = (await community.listAdminGroups()).find((entry) => entry.id === groupId)
    expect(admin?.pendingCount).toBe(1)
    const viewed = await community.getById(owner, groupId)
    expect(viewed?.recentPostCount).toBe(1)
  })

  it('admin totals and analytics leave it out; Admin › Users and the sign-up review still list it', async () => {
    const admin = await f.member('Placeholder Admin', { admin: true, country: 'IN' })
    const real = await f.member('Placeholder Member', { country: 'IN' })
    const tutorial = await f.member('Placeholder Tutorial', { testAccount: true, country: 'IN' })
    const realPost = await f.post(real, 'Placeholder real post')
    await f.post(tutorial, 'Placeholder tutorial post')

    // Sign-up spike: the three accounts above were created just now.
    const spike = createSignupSpikeRepository({ query: run as never, loadThreshold: async () => 50, testAccountFlagReady: flagReady })
    expect(await spike.countRecentSignups(60)).toBe(2)

    // Online peak.
    for (const id of [admin, real, tutorial]) await f.session(id)
    await createOnlinePeakSweep({ query: run, testAccountFlagReady: flagReady }).run()
    const peak = await run(`select value from public.ranking_metrics_daily where metric like 'online.peak_utc_h%'`)
    expect(peak.map((row) => Number(row.value))).toEqual([2])

    // Admin dashboard.
    const adminRepository = createAdminRepository({ query: run as never, testAccountFlagReady: flagReady })
    expect((await adminRepository.getAdminDashboardMetrics(admin)).activePosts).toBe(1)

    // Ranking metrics and health.
    const signals = createSignalsRepository({ query: run, testAccountFlagReady: flagReady })
    await signals.incrementMetric('feed.fixture', 1, tutorial)
    await signals.incrementMetric('feed.fixture', 1, real)
    await signals.incrementMetrics([
      { metric: 'feed.fixture_batched', amount: 5, actorProfileId: tutorial },
      { metric: 'feed.fixture_batched', amount: 2, actorProfileId: real },
    ])
    await signals.recordImpressions(real, [realPost])
    await signals.recordImpressions(tutorial, [realPost])
    await run(`insert into public.search_queries (viewer_id, normalized_query, result_count) values ($1, 'placeholder', 1), ($2, 'placeholder', 0)`, [real, tutorial])
    const health = await createRankingHealth({ query: run, testAccountFlagReady: flagReady }).load()
    expect(health[7].metrics['feed.fixture']).toBe(1)
    expect(health[7].metrics['feed.fixture_batched']).toBe(2)
    expect(health[7].postsSeen).toBe(1)
    expect(health[7].searches).toBe(1)
    expect(health[7].zeroResultSearches).toBe(0)

    // The admin filters report (its committed SQL copy), and billing counts left as they are.
    const report = adminFiltersReportStatements()
    const members = JSON.parse(String((await run(report.members))[0]!.json_build_object)) as { registered: number }
    expect(members.registered).toBe(2)

    // The moderation lists still show it.
    const users = await adminRepository.searchUsers(admin, { query: '', status: 'all', limit: 50 })
    expect(users.map((user) => user.id)).toContain(tutorial)
    expect(users.find((user) => user.id === tutorial)?.isTestAccount).toBe(true)
    const review = await createSignupReviewRepository({ query: run as never }).listCandidates(admin)
    expect(review.candidates.map((candidate) => candidate.id)).toContain(tutorial)
  })
})

describe('before migration 0125', () => {
  let db: TestDatabase
  const f = fixtures(() => db)
  const { run } = f
  let probe: ReturnType<typeof createTestAccountFlagProbe>
  const flagReady = () => probe.ready()

  beforeAll(async () => {
    db = await createTestDatabase({ skipMigrations: ['0125_test_accounts.sql'] })
    await db.query(`alter table public.profiles drop constraint if exists profiles_completed_identity_check`)
    probe = createTestAccountFlagProbe({ query: run })
  }, 120_000)

  afterAll(async () => {
    await db?.close()
  })

  it('every feed and count works and counts everyone', async () => {
    expect(await probe.ready()).toBe(false)
    const admin = await f.member('Placeholder Admin', { admin: true, country: 'IN' })
    const viewer = await f.member('Placeholder Viewer', { country: 'IN' })
    const author = await f.member('Placeholder Author', { country: 'IN' })
    await run(`insert into public.follows (follower_id, following_id) values ($1, $2)`, [viewer, author])
    const since = new Date(Date.now() - 60_000)
    const authorPost = await f.post(author, 'Fixturequery post #fixturetag')
    const groupId = await f.group(admin)
    await f.join(groupId, author, 'pending')
    for (const id of [admin, viewer, author]) await f.session(id)

    const feed = createFeedRepository({ query: run, testAccountFlagReady: flagReady })
    expect((await feed.listFeedRows({ viewerProfileId: viewer, limit: 10 })).map((row) => row.id)).toEqual([authorPost])
    expect((await feed.listRowsByIds(viewer, [authorPost])).map((row) => row.id)).toEqual([authorPost])
    const candidates = createFeedCandidateRepository({ query: run, testAccountFlagReady: flagReady })
    expect((await candidates.listCandidates({ viewerId: viewer, windowDays: 30 })).map((row) => row.id)).toContain(authorPost)
    expect(await candidates.countNewPosts(viewer, since)).toBe(1)
    const search = createSearchRepository({ transaction: (work) => work(run as never), testAccountFlagReady: flagReady })
    expect((await search.search({ viewerId: viewer, query: 'fixturequery', limits: { post: 10 } })).map((hit) => hit.id)).toContain(authorPost)

    expect((await createHashtagRepository({ query: run, testAccountFlagReady: flagReady }).getHashtagSummary('fixturetag'))?.postCount).toBe(1)

    const community = createCommunityRepository({ query: run, testAccountFlagReady: flagReady })
    expect(await community.countPendingRequests(groupId)).toBe(1)
    expect((await community.listAdminGroups()).find((entry) => entry.id === groupId)?.pendingCount).toBe(1)

    expect(await createSignupSpikeRepository({ query: run as never, loadThreshold: async () => 50, testAccountFlagReady: flagReady }).countRecentSignups(60)).toBe(3)
    await createOnlinePeakSweep({ query: run, testAccountFlagReady: flagReady }).run()
    expect((await run(`select value from public.ranking_metrics_daily where metric like 'online.peak_utc_h%'`)).map((row) => Number(row.value))).toEqual([3])
    expect((await createAdminRepository({ query: run as never, testAccountFlagReady: flagReady }).getAdminDashboardMetrics(admin)).activePosts).toBe(1)

    const signals = createSignalsRepository({ query: run, testAccountFlagReady: flagReady })
    await signals.incrementMetric('feed.fixture', 1, viewer)
    await signals.incrementMetrics([{ metric: 'feed.fixture_batched', amount: 2, actorProfileId: viewer }])
    await signals.recordImpressions(viewer, [authorPost])
    const health = await createRankingHealth({ query: run, testAccountFlagReady: flagReady }).load()
    expect(health[7].metrics['feed.fixture']).toBe(1)
    expect(health[7].metrics['feed.fixture_batched']).toBe(2)
    expect(health[7].postsSeen).toBe(1)

    // The admin filters report runs unchanged on a database without the column.
    const report = adminFiltersReportStatements()
    const members = JSON.parse(String((await run(report.members))[0]!.json_build_object)) as { registered: number }
    expect(members.registered).toBe(3)
    expect(String((await run(report.app_country_stats))[0]!.coalesce)).toContain('"registered":3')
  })
})
