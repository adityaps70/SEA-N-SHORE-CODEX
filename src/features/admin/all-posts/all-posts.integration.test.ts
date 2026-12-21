import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createAdminRepository } from '@/features/admin/repository'
import { createCountryAdminRepository } from '@/features/country-admins/repository'
import { EMPTY_ALL_POSTS_FILTERS, type AllPostsFilters } from './filters'
import { createAllPostsRepository } from './repository'

/**
 * Admin › All posts against the real schema (PGlite, every migration): every live post newest first (home feed,
 * organization, public and private community posts, job shares, test and load-test authors), each filter, keyset
 * paging, removed posts left out, the Moderation remove path reused for unreported posts, and country scoping.
 *
 * All posts is open to platform administrators, and to country admins through the existing Moderation section
 * (access.ts › ALL_POSTS_COUNTRY_SECTION, owner 16 Dec: no migration). The "as shipped" tests use that default; the
 * others pass the section explicitly. Placeholder data only.
 */
let db: TestDatabase
type Row = Record<string, unknown>
const run = (text: string, values?: readonly unknown[]) => db.query(text, values ? [...values] : undefined) as Promise<Row[]>
const transaction = async <T,>(work: (query: typeof run) => Promise<T>) => db.transaction((query) => work(query as typeof run))
let sequence = 0

let platformAdmin = ''
let partner = ''
let reporter = ''
let manila = ''
let kochi = ''
const ids: Record<string, string> = {}
const groups: Record<string, string> = {}
const companies: Record<string, string> = {}

async function profile(name: string, residence: string | null, options: { slug?: string; loadTest?: boolean; email?: string } = {}) {
  sequence += 1
  const id = String((await run(
    `insert into public.profiles (id, full_name, slug, profile_type, headline, summary, onboarding_completed_at, country_of_residence, is_load_test)
     values (gen_random_uuid(), $1, $2, 'seafarer', 'Placeholder headline', 'Placeholder summary for a test member.', now(), $3, $4)
     returning id`,
    [name, options.slug ?? `placeholder-all-posts-${sequence}`, residence, options.loadTest ?? false],
  ))[0]!.id)
  if (options.email) {
    await run(`insert into public.identity_accounts (profile_id, provider, provider_subject, email) values ($1, 'cognito', $2, $3)`, [id, `placeholder-sub-${sequence}`, options.email])
  }
  return id
}

async function company(name: string, country: string | null) {
  sequence += 1
  return String((await run(
    `insert into public.companies (slug, name, created_by, country) values ($1, $2, $3, $4) returning id`,
    [`placeholder-all-posts-org-${sequence}`, name, platformAdmin, country],
  ))[0]!.id)
}

async function group(name: string, visibility: 'public' | 'private', owner: string) {
  sequence += 1
  const id = String((await run(
    `insert into public.community_groups (name, slug, visibility, created_by) values ($1, $2, $3, $4) returning id`,
    [name, `placeholder-all-posts-group-${sequence}`, visibility, owner],
  ))[0]!.id)
  await run(`insert into public.community_group_memberships (group_id, profile_id, role, status, joined_at) values ($1, $2, 'owner', 'active', now())`, [id, owner])
  return id
}

async function post(input: {
  author: string
  at: string
  body?: string
  type?: 'standard' | 'poll' | 'repost'
  repostOf?: string
  companyId?: string
  groupId?: string
}) {
  return String((await run(
    `insert into public.posts (author_id, category, body, post_type, repost_of_post_id, company_id, group_id, created_at, updated_at)
     values ($1, 'technical_discussion', $2, $3, $4, $5, $6, $7, $7) returning id`,
    [input.author, input.body ?? (input.type === 'repost' ? '' : 'Placeholder post text.'), input.type ?? 'standard', input.repostOf ?? null, input.companyId ?? null, input.groupId ?? null, input.at],
  ))[0]!.id)
}

async function shareJob(postId: string, sharedBy: string) {
  const jobId = String((await run(
    `insert into public.jobs (title, company_name, summary, description, created_by_user_id, status, published_at, location)
     values ('Placeholder Second Engineer', 'Placeholder Company', 'Placeholder summary.', 'Placeholder description.', $1, 'published', now(), 'Placeholder Port')
     returning id`,
    [sharedBy],
  ))[0]!.id)
  await run(`insert into public.job_shares (job_id, shared_by, channel, post_id) values ($1, $2, 'feed', $3)`, [jobId, sharedBy, postId])
}

async function report(postId: string, status = 'open') {
  return String((await run(
    `insert into public.content_reports (target_type, target_id, reporter_id, reason, status) values ('post', $1, $2, 'spam', $3) returning id`,
    [postId, reporter, status],
  ))[0]!.id)
}

const allPosts = (options: Parameters<typeof createAllPostsRepository>[0] = {}) =>
  createAllPostsRepository({ query: run, countrySchemaReady: async () => true, ...options })
const admin = (options: Parameters<typeof createAdminRepository>[0] = {}) =>
  createAdminRepository({ query: run, transaction, countrySchemaReady: async () => true, ...options })
const countryAdmins = () => createCountryAdminRepository({ query: run, transaction })

async function listIds(filters: Partial<AllPostsFilters> = {}, userId = platformAdmin, repository = allPosts()) {
  return (await repository.listPosts(userId, { ...EMPTY_ALL_POSTS_FILTERS, ...filters }, { limit: 100 })).posts.map((row) => row.id)
}

const sorted = (values: Array<string | undefined>) => values.map(String).sort()

beforeAll(async () => {
  db = await createTestDatabase()
  platformAdmin = await profile('Placeholder Admin', null)
  await run(`insert into public.user_roles (user_id, role) values ($1, 'administrator')`, [platformAdmin])
  partner = await profile('Placeholder Partner', 'PH')
  reporter = await profile('Placeholder Reporter', null)
  manila = await profile('Placeholder Manila Member', 'PH', { email: 'manila.member@placeholder.example' })
  kochi = await profile('Placeholder Kochi Member', 'IN')
  const tester = await profile('E2E Placeholder Tester', 'IN', { slug: 'e2e-placeholder-tester', email: 'tester@example.com' })
  const loadTester = await profile('Placeholder Load Tester', 'IN', { loadTest: true })
  companies.ph = await company('Placeholder Manila Shipping', 'PH')
  companies.in = await company('Placeholder Kochi Marine', 'IN')
  groups.public = await group('Placeholder Deck Officers', 'public', kochi)
  groups.private = await group('Placeholder Private Engineers', 'private', manila)

  // Times are UTC; India time is UTC+5:30.
  ids.lateNov = await post({ author: kochi, at: '2026-11-30T18:00:00Z', body: 'Placeholder note, 23:30 IST on 30 Nov.' })
  ids.home = await post({ author: manila, at: '2026-11-30T19:00:00Z', body: 'Placeholder safety note, 00:30 IST on 1 Dec.' })
  ids.url = await post({ author: kochi, at: '2026-12-01T03:00:00Z', body: 'Apply at https://placeholder.example/jobs today.' })
  ids.bareDomain = await post({ author: kochi, at: '2026-12-01T04:00:00Z', body: 'Details on placeholder-ship.in for the crew.' })
  ids.indianPhone = await post({ author: kochi, at: '2026-12-01T05:00:00Z', body: 'Call 70000 00000 for the vacancy.' })
  ids.indianPhonePrefixed = await post({ author: kochi, at: '2026-12-01T05:30:00Z', body: 'Placeholder agent +91-9000000000 now.' })
  ids.internationalPhone = await post({ author: manila, at: '2026-12-01T06:00:00Z', body: 'WhatsApp +63 900 000 0000 to join.' })
  ids.email = await post({ author: kochi, at: '2026-12-01T07:00:00Z', body: 'Write to crew@placeholder.com. Crew of 24 on a 180000 DWT vessel in 2026.' })
  ids.phOrg = await post({ author: kochi, at: '2026-12-02T08:00:00Z', companyId: companies.ph, body: 'Placeholder organization update.' })
  ids.inOrg = await post({ author: kochi, at: '2026-12-02T09:00:00Z', companyId: companies.in, body: 'Placeholder organization update.' })
  ids.publicGroup = await post({ author: kochi, at: '2026-12-03T08:00:00Z', groupId: groups.public, body: 'Placeholder community question.' })
  ids.privateGroup = await post({ author: manila, at: '2026-12-03T09:00:00Z', groupId: groups.private, body: 'Placeholder private community question.' })
  ids.jobShare = await post({ author: manila, at: '2026-12-04T08:00:00Z', body: 'Placeholder job share caption.' })
  await shareJob(ids.jobShare, manila)
  ids.poll = await post({ author: kochi, at: '2026-12-05T08:00:00Z', type: 'poll', body: 'Placeholder poll question?' })
  ids.repost = await post({ author: kochi, at: '2026-12-05T09:00:00Z', type: 'repost', repostOf: ids.home })
  ids.tester = await post({ author: tester, at: '2026-12-06T08:00:00Z', body: 'Placeholder test account post.' })
  ids.loadTester = await post({ author: loadTester, at: '2026-12-06T09:00:00Z', body: 'Placeholder load test post.' })
  // Two posts at the very same moment: the id breaks the tie, so paging never skips or repeats one.
  ids.tieA = await post({ author: manila, at: '2026-12-07T08:00:00.123456Z', body: 'Placeholder tie one.' })
  ids.tieB = await post({ author: manila, at: '2026-12-07T08:00:00.123456Z', body: 'Placeholder tie two.' })
  ids.removed = await post({ author: manila, at: '2026-12-08T08:00:00Z', body: 'Placeholder removed post.' })
  await run(
    `update public.posts set deleted_at = now(), deleted_by = $2, deletion_reason = 'Placeholder reason.', purge_after = now() + interval '30 days' where id = $1`,
    [ids.removed, platformAdmin],
  )

  ids.urlReport = await report(ids.url, 'open')
  await report(ids.phOrg, 'dismissed')
}, 120_000)

afterAll(async () => {
  await db?.close()
})

const LIVE = () => [
  'lateNov', 'home', 'url', 'bareDomain', 'indianPhone', 'indianPhonePrefixed', 'internationalPhone', 'email', 'phOrg', 'inOrg',
  'publicGroup', 'privateGroup', 'jobShare', 'poll', 'repost', 'tester', 'loadTester', 'tieA', 'tieB',
].map((key) => ids[key]!)

describe('Admin › All posts list (platform administrator)', () => {
  it('lists every live post newest first: home, organizations, public and private communities, job shares, test accounts', async () => {
    const listed = await listIds()
    expect(sorted(listed)).toEqual(sorted(LIVE()))
    expect(listed).not.toContain(ids.removed)
    expect(listed.slice(0, 2).sort()).toEqual([ids.tieA, ids.tieB].sort())
    expect(listed.indexOf(ids.loadTester)).toBe(2)
    expect(listed[listed.length - 1]).toBe(ids.lateNov)
  })

  it('describes each row: author, where it was posted, country, reports and test markers', async () => {
    const { posts } = await allPosts().listPosts(platformAdmin, EMPTY_ALL_POSTS_FILTERS, { limit: 100 })
    const byId = new Map(posts.map((row) => [row.id, row]))
    expect(byId.get(ids.privateGroup)).toMatchObject({
      community: { id: groups.private, name: 'Placeholder Private Engineers', isPrivate: true, archived: false },
      organization: null,
      jobShare: null,
      country: 'PH',
      author: { id: manila, fullName: 'Placeholder Manila Member', email: 'manila.member@placeholder.example', loadTest: false, testAccount: false },
    })
    expect(byId.get(ids.publicGroup)?.community).toMatchObject({ isPrivate: false })
    expect(byId.get(ids.phOrg)).toMatchObject({ organization: { id: companies.ph, name: 'Placeholder Manila Shipping' }, country: 'PH', reports: { total: 1, open: 0 } })
    expect(byId.get(ids.jobShare)?.jobShare).toEqual({ jobId: expect.any(String), title: 'Placeholder Second Engineer' })
    expect(byId.get(ids.url)).toMatchObject({ reports: { total: 1, open: 1 }, country: 'IN', community: null, organization: null })
    expect(byId.get(ids.repost)).toMatchObject({ postType: 'repost', body: '', repostOfPostId: ids.home })
    expect(byId.get(ids.tester)?.author).toMatchObject({ slug: 'e2e-placeholder-tester', email: 'tester@example.com' })
    expect(byId.get(ids.loadTester)?.author.loadTest).toBe(true)
    expect(byId.get(ids.home)?.createdAt).toBe('2026-11-30T19:00:00.000000Z')
  })

  it('filters by date range in India time', async () => {
    const december = await listIds({ from: '2026-12-01' })
    expect(december).toContain(ids.home)
    expect(december).not.toContain(ids.lateNov)
    expect(sorted(await listIds({ from: '2026-11-30', to: '2026-11-30' }))).toEqual([ids.lateNov])
    expect(sorted(await listIds({ from: '2026-12-03', to: '2026-12-04' }))).toEqual(sorted([ids.publicGroup, ids.privateGroup, ids.jobShare]))
  })

  it('filters by post type', async () => {
    expect(await listIds({ postType: 'poll' })).toEqual([ids.poll])
    expect(await listIds({ postType: 'repost' })).toEqual([ids.repost])
    const standard = await listIds({ postType: 'standard' })
    expect(standard).not.toContain(ids.poll)
    expect(standard).not.toContain(ids.repost)
    expect(standard.length).toBe(LIVE().length - 2)
  })

  it('filters by where it was posted', async () => {
    expect(sorted(await listIds({ postedIn: 'community' }))).toEqual(sorted([ids.publicGroup, ids.privateGroup]))
    expect(sorted(await listIds({ postedIn: 'organization' }))).toEqual(sorted([ids.phOrg, ids.inOrg]))
    expect(await listIds({ postedIn: 'job_share' })).toEqual([ids.jobShare])
    const home = await listIds({ postedIn: 'home' })
    for (const key of ['publicGroup', 'privateGroup', 'phOrg', 'inOrg', 'jobShare']) expect(home).not.toContain(ids[key])
    expect(home).toContain(ids.home)
  })

  it('filters by one community (a private one included) or one organization', async () => {
    expect(await listIds({ groupId: groups.private })).toEqual([ids.privateGroup])
    expect(await listIds({ groupId: groups.public })).toEqual([ids.publicGroup])
    expect(await listIds({ companyId: companies.in })).toEqual([ids.inOrg])
  })

  it('offers every community (private ones marked) and every organization that has posted', async () => {
    const places = await allPosts().listPlaceOptions(platformAdmin)
    // The migrations also seed a few starter communities; ours are among them, A to Z.
    expect(places.communities).toContainEqual({ id: groups.public, name: 'Placeholder Deck Officers', isPrivate: false, archived: false })
    expect(places.communities).toContainEqual({ id: groups.private, name: 'Placeholder Private Engineers', isPrivate: true, archived: false })
    const names = places.communities.map((row) => row.name.toLowerCase())
    expect(names).toEqual([...names].sort())
    expect(places.organizations).toEqual([
      { id: companies.in, name: 'Placeholder Kochi Marine' },
      { id: companies.ph, name: 'Placeholder Manila Shipping' },
    ])
  })

  it('filters by country: the organization a post is published as, or else the author', async () => {
    expect(sorted(await listIds({ country: 'PH' }))).toEqual(sorted([
      ids.home, ids.internationalPhone, ids.phOrg, ids.privateGroup, ids.jobShare, ids.tieA, ids.tieB,
    ]))
    expect(await listIds({ country: 'IN' })).not.toContain(ids.phOrg)
    expect(await listIds({ country: 'SG' })).toEqual([])
  })

  it('finds links and Indian or international phone numbers in the text, and not emails or other numbers', async () => {
    expect(sorted(await listIds({ hasContact: true }))).toEqual(sorted([
      ids.url, ids.bareDomain, ids.indianPhone, ids.indianPhonePrefixed, ids.internationalPhone,
    ]))
  })

  it('filters reported and not reported posts (a report in any state counts)', async () => {
    expect(sorted(await listIds({ reported: 'yes' }))).toEqual(sorted([ids.url, ids.phOrg]))
    const notReported = await listIds({ reported: 'no' })
    expect(notReported).not.toContain(ids.url)
    expect(notReported).not.toContain(ids.phOrg)
    expect(notReported.length).toBe(LIVE().length - 2)
  })

  it('combines filters', async () => {
    expect(await listIds({ country: 'IN', hasContact: true, reported: 'yes', from: '2026-12-01', to: '2026-12-01' })).toEqual([ids.url])
  })

  it('pages newest first with a keyset cursor, never skipping or repeating a post (ties included)', async () => {
    const repository = allPosts()
    const seen: string[] = []
    let cursor = null as Awaited<ReturnType<typeof repository.listPosts>>['nextCursor']
    for (let page = 0; page < 20; page += 1) {
      const result = await repository.listPosts(platformAdmin, EMPTY_ALL_POSTS_FILTERS, { cursor, limit: 3 })
      seen.push(...result.posts.map((row) => row.id))
      expect(result.posts.length).toBeLessThanOrEqual(3)
      cursor = result.nextCursor
      if (!cursor) break
    }
    expect(seen).toEqual(await listIds())
    expect(new Set(seen).size).toBe(LIVE().length)
  })

  it('pages with filters too', async () => {
    const repository = allPosts()
    const first = await repository.listPosts(platformAdmin, { ...EMPTY_ALL_POSTS_FILTERS, country: 'PH' }, { limit: 4 })
    expect(first.nextCursor).not.toBeNull()
    const second = await repository.listPosts(platformAdmin, { ...EMPTY_ALL_POSTS_FILTERS, country: 'PH' }, { limit: 4, cursor: first.nextCursor })
    expect(second.nextCursor).toBeNull()
    expect([...first.posts, ...second.posts].map((row) => row.id)).toEqual(await listIds({ country: 'PH' }))
  })

  it('reads newest first from the existing posts_feed_idx (no new index)', async () => {
    const plan = await transaction(async (query) => {
      await query('set local enable_seqscan = off')
      return query(`explain select p.id from public.posts p where p.deleted_at is null
        and (p.created_at, p.id) < ('2026-12-05T00:00:00Z'::timestamptz, '00000000-0000-0000-0000-000000000000'::uuid)
        order by p.created_at desc, p.id desc limit 51`)
    })
    expect(plan.map((row) => String(row['QUERY PLAN'])).join('\n')).toMatch(/posts_feed_idx/)
  })

  it('marks the test-account flag once profiles.is_test_account exists (a later migration)', async () => {
    const before = await allPosts().listPosts(platformAdmin, { ...EMPTY_ALL_POSTS_FILTERS, postType: 'poll' })
    expect(before.posts[0]?.author.testAccount).toBe(false)
    await run(`alter table public.profiles add column if not exists is_test_account boolean not null default false`)
    await run(`update public.profiles set is_test_account = true where id = $1`, [kochi])
    const after = await allPosts().listPosts(platformAdmin, { ...EMPTY_ALL_POSTS_FILTERS, postType: 'poll' })
    expect(after.posts[0]?.author.testAccount).toBe(true)
    await run(`alter table public.profiles drop column is_test_account`)
  })

  it('refuses anyone who is not an administrator', async () => {
    await expect(allPosts().listPosts(reporter, EMPTY_ALL_POSTS_FILTERS)).rejects.toThrow('admin_forbidden')
    await expect(allPosts().listPlaceOptions(reporter)).rejects.toThrow('admin_forbidden')
  })
})

describe('Admin › All posts for country admins', () => {
  it('as shipped: without the Moderation section a country admin gets nothing, whatever else they have', async () => {
    await countryAdmins().grant(platformAdmin, partner, ['PH'], { organizations: 'act', events: 'act', communities: 'act' })
    await expect(allPosts().listPosts(partner, EMPTY_ALL_POSTS_FILTERS)).rejects.toThrow('admin_forbidden')
    await expect(allPosts().requireAccess(partner, 'act')).rejects.toThrow('admin_forbidden')
    await expect(admin().moderateContent(partner, { targetType: 'post', targetId: ids.home!, action: 'remove', note: 'Placeholder note.' }, { via: 'all_posts' }))
      .rejects.toThrow('admin_forbidden')
    expect((await run(`select deleted_at from public.posts where id = $1`, [ids.home]))[0]!.deleted_at).toBeNull()
  })

  it('as shipped: Moderation "view" sees their countries\u2019 posts but may not remove', async () => {
    await countryAdmins().grant(platformAdmin, partner, ['PH'], { moderation: 'view' })
    const listed = await listIds({}, partner, allPosts())
    expect(listed).toContain(ids.home)
    expect(listed).not.toContain(ids.bareDomain)
    await expect(allPosts().requireAccess(partner, 'act')).rejects.toThrow('admin_forbidden')
    await expect(admin().moderateContent(partner, { targetType: 'post', targetId: ids.home!, action: 'remove', note: 'Placeholder note.' }, { via: 'all_posts' }))
      .rejects.toThrow('admin_forbidden')
  })

  // The same rule, passed explicitly (access.ts › ALL_POSTS_COUNTRY_SECTION is 'moderation').
  const withRule = { countrySection: 'moderation' } as const

  it('with the country rule: needs the section, then sees only posts of their countries', async () => {
    await countryAdmins().grant(platformAdmin, partner, ['PH'], { organizations: 'act' })
    await expect(listIds({}, partner, allPosts(withRule))).rejects.toThrow('admin_forbidden')
    await countryAdmins().grant(platformAdmin, partner, ['PH'], { organizations: 'act', moderation: 'view' })
    const phPosts = sorted([ids.home, ids.internationalPhone, ids.phOrg, ids.privateGroup, ids.jobShare, ids.tieA, ids.tieB])
    expect(sorted(await listIds({}, partner, allPosts(withRule)))).toEqual(phPosts)
    // Their country filter cannot reach past their countries.
    expect(await listIds({ country: 'IN' }, partner, allPosts(withRule))).toEqual([])
    expect(await listIds({ postedIn: 'community' }, partner, allPosts(withRule))).toEqual([ids.privateGroup])
    const places = await allPosts(withRule).listPlaceOptions(partner)
    expect(places.communities.map((row) => row.id)).toEqual([groups.private])
    expect(places.organizations.map((row) => row.id)).toEqual([companies.ph])
  })

  it('with the country rule: removing needs "act" and stays inside their countries, audited as a country admin', async () => {
    const adminWithRule = admin({ allPostsCountrySection: 'moderation' })
    await expect(adminWithRule.moderateContent(partner, { targetType: 'post', targetId: ids.internationalPhone!, action: 'remove', note: 'Placeholder note.' }, { via: 'all_posts' }))
      .rejects.toThrow('admin_forbidden')
    await expect(allPosts(withRule).requireAccess(partner, 'act')).rejects.toThrow('admin_forbidden')

    await countryAdmins().grant(platformAdmin, partner, ['PH'], { organizations: 'act', moderation: 'act' })
    await expect(allPosts(withRule).requireAccess(partner, 'act')).resolves.toEqual({ kind: 'country', countries: ['PH'], level: 'act' })
    await expect(adminWithRule.moderateContent(partner, { targetType: 'post', targetId: ids.bareDomain!, action: 'remove', note: 'Placeholder note.' }, { via: 'all_posts' }))
      .rejects.toThrow('moderation_out_of_scope')
    await adminWithRule.moderateContent(partner, { targetType: 'post', targetId: ids.internationalPhone!, action: 'remove', note: 'Placeholder country note.' }, { via: 'all_posts' })
    const [audit] = await run(`select metadata from public.audit_events where target_id = $1 and action = 'moderation.content_removed'`, [ids.internationalPhone])
    expect(audit!.metadata).toMatchObject({ actorRole: 'country_admin', section: 'all_posts', country: 'PH', reportCount: 0, note: 'Placeholder country note.' })
    expect(await listIds({}, partner, allPosts(withRule))).not.toContain(ids.internationalPhone)
  })
})

describe('Admin › All posts › Remove (the Moderation remove path)', () => {
  it('removes an unreported post: deletion reason, moderation action, audit entry, then Deleted content', async () => {
    await admin().moderateContent(platformAdmin, { targetType: 'post', targetId: ids.poll!, action: 'remove', note: 'Placeholder spam reason.' }, { via: 'all_posts' })

    const [stored] = await run(`select deleted_at, deleted_by, deletion_reason, purge_after from public.posts where id = $1`, [ids.poll])
    expect(stored!.deleted_at).not.toBeNull()
    expect(stored!.purge_after).not.toBeNull()
    expect(stored).toMatchObject({ deleted_by: platformAdmin, deletion_reason: 'Placeholder spam reason.' })
    expect(await run(`select action, report_id, note from public.moderation_actions where target_type = 'post' and target_id = $1`, [ids.poll]))
      .toEqual([{ action: 'remove', report_id: null, note: 'Placeholder spam reason.' }])
    const [audit] = await run(`select actor_id, target_type, metadata from public.audit_events where target_id = $1 and action = 'moderation.content_removed'`, [ids.poll])
    expect(audit).toMatchObject({
      actor_id: platformAdmin,
      target_type: 'post',
      metadata: { note: 'Placeholder spam reason.', previousState: 'visible', reportCount: 0, actorRole: 'platform_admin', section: 'all_posts', country: 'IN' },
    })

    expect(await listIds()).not.toContain(ids.poll)
    expect((await admin().listDeletedPosts(platformAdmin, 100)).map((row) => row.id)).toContain(ids.poll)
  })

  it('removing a reported post closes its reports, as Moderation does', async () => {
    await admin().moderateContent(platformAdmin, { targetType: 'post', targetId: ids.url!, action: 'remove', note: 'Placeholder scam link.' }, { via: 'all_posts' })
    expect(await run(`select status, reviewed_by, reviewer_note from public.content_reports where target_id = $1`, [ids.url]))
      .toEqual([{ status: 'resolved', reviewed_by: platformAdmin, reviewer_note: 'Placeholder scam link.' }])
    expect(await run(`select report_id from public.moderation_actions where target_id = $1`, [ids.url])).toEqual([{ report_id: ids.urlReport }])
  })

  it('leaves an already removed post as it is', async () => {
    await expect(admin().moderateContent(platformAdmin, { targetType: 'post', targetId: ids.removed!, action: 'remove', note: 'Placeholder again.' }, { via: 'all_posts' }))
      .rejects.toThrow('all_posts_already_removed')
    expect((await run(`select deletion_reason from public.posts where id = $1`, [ids.removed]))[0]).toEqual({ deletion_reason: 'Placeholder reason.' })
  })

  it('only removes posts, and Moderation itself still needs a report', async () => {
    await expect(admin().moderateContent(platformAdmin, { targetType: 'post', targetId: ids.tester!, action: 'dismiss', note: 'Placeholder note.' }, { via: 'all_posts' }))
      .rejects.toThrow('admin_forbidden')
    await expect(admin().moderateContent(platformAdmin, { targetType: 'comment', targetId: ids.tester!, action: 'remove', note: 'Placeholder note.' }, { via: 'all_posts' }))
      .rejects.toThrow('admin_forbidden')
    await expect(admin().moderateContent(platformAdmin, { targetType: 'post', targetId: ids.tester!, action: 'remove', note: 'Placeholder note.' }))
      .rejects.toThrow('moderation_case_not_found')
    await expect(admin().moderateContent(reporter, { targetType: 'post', targetId: ids.tester!, action: 'remove', note: 'Placeholder note.' }, { via: 'all_posts' }))
      .rejects.toThrow('admin_forbidden')
    expect((await run(`select deleted_at from public.posts where id = $1`, [ids.tester]))[0]!.deleted_at).toBeNull()
  })
})

describe('Admin › All posts: what each post contains (owner, 17 Dec)', () => {
  async function media(postId: string, position: number, path: string, mimeType: string, extra: { alt?: string; fileName?: string; pages?: number } = {}) {
    await run(
      `insert into public.post_media (post_id, storage_path, mime_type, alt_text, position, file_name, page_count) values ($1, $2, $3, $4, $5, $6, $7)`,
      [postId, path, mimeType, extra.alt ?? null, position, extra.fileName ?? null, extra.pages ?? null],
    )
  }

  it('loads the full text, every file in order, poll options with votes, counts, and reposted originals', async () => {
    const longBody = 'Placeholder long moderation text. '.repeat(40).trim()
    expect(longBody.length).toBeGreaterThan(1000)
    const withMedia = await post({ author: kochi, at: '2027-01-02T08:00:00Z', body: longBody })
    await media(withMedia, 0, `placeholder/${withMedia}/video.mp4`, 'video/mp4')
    await media(withMedia, 1, `placeholder/${withMedia}/photo.jpg`, 'image/jpeg', { alt: 'Placeholder deck photo' })
    await media(withMedia, 2, `placeholder/${withMedia}/checklist.pdf`, 'application/pdf', { fileName: 'Placeholder checklist.pdf', pages: 3 })
    await run(`insert into public.post_reaction_counts (post_id, like_count, support_count, respect_count, on_point_count) values ($1, 2, 1, 0, 1)`, [withMedia])
    await run(`insert into public.post_stats (post_id, reactions, comments) values ($1, 4, 5)`, [withMedia])

    const pollPost = await post({ author: kochi, at: '2027-01-02T09:00:00Z', type: 'poll', body: 'Placeholder poll question?' })
    // A poll commits with 2 to 6 options (the schema checks it at the end of the transaction).
    const options = await transaction(async (query) => {
      await query(`insert into public.post_polls (post_id) values ($1)`, [pollPost])
      return query(
        `insert into public.post_poll_options (post_id, label, position) values ($1, 'Placeholder yes', 0), ($1, 'Placeholder no', 1) returning id, position`,
        [pollPost],
      )
    })
    const yes = options.find((option) => option.position === 0)!.id
    await run(`insert into public.post_poll_option_counts (option_id, votes) values ($1, 3)`, [yes])

    const original = await post({ author: manila, at: '2027-01-02T10:00:00Z', groupId: groups.private, body: 'Placeholder original with a photo.' })
    await media(original, 0, `placeholder/${original}/photo.webp`, 'image/webp')
    const repost = await post({ author: kochi, at: '2027-01-02T11:00:00Z', type: 'repost', repostOf: original })

    const gone = await post({ author: kochi, at: '2027-01-02T12:00:00Z', body: 'Placeholder original, removed later.' })
    await media(gone, 0, `placeholder/${gone}/photo.png`, 'image/png')
    const repostOfGone = await post({ author: kochi, at: '2027-01-02T13:00:00Z', type: 'repost', repostOf: gone })
    await run(`update public.posts set deleted_at = now(), deleted_by = $2, deletion_reason = 'Placeholder reason.', purge_after = now() + interval '30 days' where id = $1`, [gone, platformAdmin])

    const { posts } = await allPosts().listPosts(platformAdmin, { ...EMPTY_ALL_POSTS_FILTERS, from: '2027-01-01' }, { limit: 100 })
    const byId = new Map(posts.map((row) => [row.id, row]))

    expect(byId.get(withMedia)!.body).toBe(longBody)
    expect(byId.get(withMedia)!.media).toEqual([
      { id: expect.any(String), storagePath: `placeholder/${withMedia}/video.mp4`, mimeType: 'video/mp4', altText: null, fileName: null, pageCount: null },
      { id: expect.any(String), storagePath: `placeholder/${withMedia}/photo.jpg`, mimeType: 'image/jpeg', altText: 'Placeholder deck photo', fileName: null, pageCount: null },
      { id: expect.any(String), storagePath: `placeholder/${withMedia}/checklist.pdf`, mimeType: 'application/pdf', altText: null, fileName: 'Placeholder checklist.pdf', pageCount: 3 },
    ])
    expect(byId.get(withMedia)).toMatchObject({ counts: { reactions: 4, comments: 5 }, poll: null, repostOf: null })

    expect(byId.get(pollPost)!.poll).toEqual({
      totalVotes: 3,
      options: [{ id: yes, label: 'Placeholder yes', votes: 3 }, { id: expect.any(String), label: 'Placeholder no', votes: 0 }],
    })
    expect(byId.get(pollPost)!.counts).toEqual({ reactions: 0, comments: 0 })

    expect(byId.get(repost)!.repostOf).toEqual({
      id: original,
      removed: false,
      body: 'Placeholder original with a photo.',
      createdAt: '2027-01-02T10:00:00.000000Z',
      author: { fullName: 'Placeholder Manila Member', slug: expect.any(String) },
      community: { name: 'Placeholder Private Engineers', isPrivate: true },
      organization: null,
      media: [{ id: expect.any(String), storagePath: `placeholder/${original}/photo.webp`, mimeType: 'image/webp', altText: null, fileName: null, pageCount: null }],
      poll: null,
    })
    // A removed original: the repost stays listed, and none of the original is shown.
    expect(byId.get(repostOfGone)!.repostOf).toMatchObject({ id: gone, removed: true, body: '', media: [] })
    expect(byId.has(gone)).toBe(false)

    // "Has photos or videos": the post's own, or its live original's; documents alone and polls do not count.
    expect(sorted(await listIds({ from: '2027-01-01', hasMedia: true }))).toEqual(sorted([withMedia, original, repost]))
  })

  it('a country admin\u2019s "Has photos or videos" stays inside their countries', async () => {
    await countryAdmins().grant(platformAdmin, partner, ['PH'], { moderation: 'view' })
    const listed = await listIds({ from: '2027-01-01', hasMedia: true }, partner, allPosts())
    expect(listed).toHaveLength(1)
    const { posts } = await allPosts().listPosts(partner, { ...EMPTY_ALL_POSTS_FILTERS, from: '2027-01-01', hasMedia: true })
    expect(posts[0]).toMatchObject({ author: { fullName: 'Placeholder Manila Member' }, community: { isPrivate: true } })
  })
})
