import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createAccessRepository } from '@/features/access/repository'
import { createAdminRepository } from '@/features/admin/repository'
import { planVisibleSql } from '@/features/billing/plan-visibility'
import { publicPostSql } from '@/features/feed/repository'
import { listableOrganizationSql } from '@/features/profiles/organization-link-repository'
import { createOrganizationMentionSearchRepository } from './mention-search-repository'
import { createOrganizationWorkspaceRepository } from './workspace-repository'

/**
 * Organization closure (owner, 3 Dec; migration 0116) against the real schema (PGlite, every migration): the
 * migration, the public filters, the access gate, Admin › Close organization (audit row, live-subscription refusal,
 * reopen) and the one-off data fix for the test organization. Placeholder data only.
 */
let db: TestDatabase
type Row = Record<string, unknown>
const run = (text: string, values?: readonly unknown[]) => db.query(text, values ? [...values] : undefined) as Promise<Row[]>
const transaction = async <T,>(work: (query: typeof run) => Promise<T>) => db.transaction((query) => work(query as typeof run))
const workspace = () => createOrganizationWorkspaceRepository({ query: run })
const admin = () => createAdminRepository({ query: run, transaction, countrySchemaReady: async () => true })
let sequence = 0

let platformAdmin = ''
let member = ''
let organizationPrice = ''

const MIGRATION = join(process.cwd(), 'infra/aws/database/migrations/0116_organization_closure.sql')
const DATA_FIX = join(process.cwd(), 'infra/aws/database/data-fixes/close_anchor_sandbox.sql')

function statements(path: string) {
  return readFileSync(path, 'utf8').split('-- statement-breakpoint').filter((statement) => /\b(alter|do)\b/i.test(statement))
}

async function profile(name: string) {
  sequence += 1
  return String((await run(
    `insert into public.profiles (id, full_name, slug, profile_type, headline, summary, onboarding_completed_at)
     values (gen_random_uuid(), $1, $2, 'seafarer', 'Placeholder headline', 'Placeholder summary for a test member.', now())
     returning id`,
    [name, `placeholder-closure-${sequence}`],
  ))[0]!.id)
}

async function company(input: { name?: string; createdBy?: string; createdAt?: string } = {}) {
  sequence += 1
  const slug = `placeholder-closure-org-${sequence}`
  const [row] = await run(
    `insert into public.companies (slug, name, created_by, is_verified, claim_status, created_at)
     values ($1, $2, $3, true, 'claimed', coalesce($4::timestamptz, now())) returning id`,
    [slug, input.name ?? `Placeholder Closure Org ${sequence}`, input.createdBy ?? platformAdmin, input.createdAt ?? null],
  )
  return { id: String(row!.id), slug }
}

async function checkout(companyId: string, status: string, providerStatus: string | null = null) {
  sequence += 1
  await run(
    `insert into public.subscription_checkouts
       (company_id, created_by, plan_code, plan_price_id, billing_interval, amount_minor, provider_environment, provider_subscription_id, status, provider_status)
     values ($1, $2, 'organization_pro', $3, 'month', 100000, 'sandbox', $4, $5, $6)`,
    [companyId, platformAdmin, organizationPrice, `placeholder_sub_${sequence}`, status, providerStatus],
  )
}

async function audits(companyId: string, action: string) {
  return run(`select actor_id, metadata from public.audit_events where target_type = 'company' and target_id = $1 and action = $2`, [companyId, action])
}

async function searchVisibility(companyId: string) {
  return (await run(`select visibility from public.search_documents where kind = 'org' and entity_id = $1`, [companyId]))[0]?.visibility
}

async function listable(companyId: string) {
  return (await run(`select 1 from public.companies c where c.id = $1 and ${listableOrganizationSql('c')}`, [companyId])).length === 1
}

async function job(companyId: string) {
  return String((await run(
    `insert into public.jobs (title, company_name, company_id, summary, description, created_by_user_id, status, published_at, location)
     values ('Placeholder Chief Officer', 'Placeholder Company', $1, 'Placeholder summary.', 'Placeholder description.', $2, 'published', now(), 'Placeholder Port')
     returning id`,
    [companyId, member],
  ))[0]!.id)
}

async function jobVisible(jobId: string) {
  return (await run(`select 1 from public.jobs j where j.id = $1 and ${planVisibleSql('job', 'j')}`, [jobId])).length === 1
}

async function postAs(companyId: string) {
  return String((await run(
    `insert into public.posts (author_id, category, body, post_type, company_id, audience) values ($1, 'technical_discussion', 'Placeholder text', 'standard', $2, 'anyone') returning id`,
    [member, companyId],
  ))[0]!.id)
}

async function postPublic(postId: string) {
  return (await run(
    `select 1 from public.posts p join public.profiles author on author.id = p.author_id where p.id = $1 and ${publicPostSql('p', 'author')}`,
    [postId],
  )).length === 1
}

async function runDataFix() {
  for (const statement of statements(DATA_FIX)) await run(statement)
}

beforeAll(async () => {
  db = await createTestDatabase()
  platformAdmin = await profile('Placeholder Platform Admin')
  member = await profile('Placeholder Member')
  await run(`insert into public.user_roles (user_id, role) values ($1, 'administrator')`, [platformAdmin])
  organizationPrice = String((await run(`select id from public.plan_prices where plan_code = 'organization_pro' and billing_interval = 'month' limit 1`))[0]!.id)
}, 120_000)

afterAll(async () => {
  await db?.close()
})

describe('migration 0116', () => {
  it('adds the closure columns and checks, and is safe to apply again', async () => {
    for (const statement of statements(MIGRATION)) await run(statement)
    const columns = (await run(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'companies' and column_name like 'closed_%' order by column_name`,
    )).map((row) => row.column_name)
    expect(columns).toEqual(['closed_at', 'closed_by', 'closed_reason'])
    const constraints = (await run(
      `select conname from pg_constraint where conrelid = 'public.companies'::regclass and conname in ('companies_closed_reason_check', 'companies_closure_check') order by conname`,
    )).map((row) => row.conname)
    expect(constraints).toEqual(['companies_closed_reason_check', 'companies_closure_check'])
  })

  it('leaves existing organizations open and refuses a half-written closure', async () => {
    const organization = await company()
    expect((await run(`select closed_at, closed_by, closed_reason from public.companies where id = $1`, [organization.id]))[0]).toEqual({ closed_at: null, closed_by: null, closed_reason: null })
    await expect(run(`update public.companies set closed_at = now() where id = $1`, [organization.id])).rejects.toThrow(/companies_closure_check/)
    await expect(run(`update public.companies set closed_at = now(), closed_reason = '  padded  ' where id = $1`, [organization.id])).rejects.toThrow(/companies_closed_reason_check/)
    await expect(run(`update public.companies set closed_at = now(), closed_reason = $2 where id = $1`, [organization.id, 'x'.repeat(501)])).rejects.toThrow(/companies_closed_reason_check/)
    await expect(run(`update public.companies set closed_reason = 'Placeholder' where id = $1`, [organization.id])).rejects.toThrow(/companies_closure_check/)
  })
})

describe('closing an organization (Admin › Organizations › Close organization)', () => {
  it('hides the organization and everything published as it, and closes its workspace', async () => {
    const organization = await company()
    await run(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'owner', now())`, [organization.id, member])
    const jobId = await job(organization.id)
    const postId = await postAs(organization.id)

    // Open: shown everywhere.
    expect((await workspace().getPublicBySlug(organization.slug))?.id).toBe(organization.id)
    expect((await workspace().listPublicSitemapOrganizations(50_000)).map((entry) => entry.slug)).toContain(organization.slug)
    expect(await listable(organization.id)).toBe(true)
    expect(await jobVisible(jobId)).toBe(true)
    expect(await postPublic(postId)).toBe(true)
    expect(await searchVisibility(organization.id)).toBe('public')
    const mentions = createOrganizationMentionSearchRepository({ query: run })
    const ownName = (await run(`select name from public.companies where id = $1`, [organization.id]))[0]!.name as string
    expect((await mentions.searchMentionableOrganizations(ownName)).map((entry) => entry.id)).toContain(organization.id)
    const before = await createAccessRepository({ query: run }).getAccessContext(member)
    expect(before.organizationMemberships.map((entry) => entry.companyId)).toContain(organization.id)

    await expect(admin().closeOrganization(platformAdmin, organization.id, 'Placeholder closure reason')).resolves.toEqual({ slug: organization.slug })

    // Closed: hidden from every public surface.
    expect(await workspace().getPublicBySlug(organization.slug)).toBeNull()
    expect((await workspace().listPublicSitemapOrganizations(50_000)).map((entry) => entry.slug)).not.toContain(organization.slug)
    expect(await listable(organization.id)).toBe(false)
    expect(await jobVisible(jobId)).toBe(false)
    expect(await postPublic(postId)).toBe(false)
    expect(await searchVisibility(organization.id)).toBe('hidden')
    expect((await mentions.searchMentionableOrganizations(ownName)).map((entry) => entry.id)).not.toContain(organization.id)

    // The workspace still loads for its members (closed state), and the access gate grants nothing for it.
    const closed = await workspace().getBySlug(organization.slug)
    expect(closed?.closure).toMatchObject({ reason: 'Placeholder closure reason' })
    const after = await createAccessRepository({ query: run }).getAccessContext(member)
    expect(after.organizationMemberships.map((entry) => entry.companyId)).not.toContain(organization.id)
    expect(after.closedOrganizationMemberships).toEqual([{ companyId: organization.id, role: 'owner' }])

    // Nobody can start following it.
    const follower = await profile('Placeholder Follower')
    await workspace().followOrganization(follower, organization.id)
    expect(await run(`select 1 from public.organization_follows where company_id = $1 and follower_id = $2`, [organization.id, follower])).toHaveLength(0)

    // Nothing was deleted, and the audit log says who, why and from where.
    expect(await run(`select 1 from public.jobs where id = $1`, [jobId])).toHaveLength(1)
    expect(await run(`select 1 from public.posts where id = $1`, [postId])).toHaveLength(1)
    expect(await run(`select 1 from public.company_members where company_id = $1`, [organization.id])).toHaveLength(1)
    const rows = await audits(organization.id, 'organization.closed')
    expect(rows).toEqual([{ actor_id: platformAdmin, metadata: { reason: 'Placeholder closure reason', source: 'admin' } }])
    const stored = (await run(`select closed_by, closed_reason, closed_at is not null as closed from public.companies where id = $1`, [organization.id]))[0]
    expect(stored).toEqual({ closed_by: platformAdmin, closed_reason: 'Placeholder closure reason', closed: true })

    // Admin still sees it, with the closure.
    const target = await admin().getOrganizationClosureTarget(platformAdmin, organization.id)
    expect(target).toMatchObject({ id: organization.id, closure: { reason: 'Placeholder closure reason' }, hasLiveSubscription: false })
    await expect(admin().closeOrganization(platformAdmin, organization.id, 'Again')).rejects.toThrow('organization_already_closed')
  })

  it.each([
    ['active', null],
    ['on_hold', null],
    ['paused', null],
    ['pending_approval', null],
    ['replaced', null],
  ])('refuses while a %s Cashfree checkout is live, and changes nothing', async (status, providerStatus) => {
    const organization = await company()
    await checkout(organization.id, status, providerStatus)
    expect((await admin().getOrganizationClosureTarget(platformAdmin, organization.id))?.hasLiveSubscription).toBe(true)
    await expect(admin().closeOrganization(platformAdmin, organization.id, 'Placeholder reason')).rejects.toThrow('organization_live_subscription')
    expect((await run(`select closed_at from public.companies where id = $1`, [organization.id]))[0]!.closed_at).toBeNull()
    expect(await audits(organization.id, 'organization.closed')).toHaveLength(0)
    expect(await searchVisibility(organization.id)).toBe('public')
  })

  it('closes once every checkout is cancelled, ended, failed or confirmed cancelled at Cashfree', async () => {
    const organization = await company()
    await checkout(organization.id, 'cancelled')
    await checkout(organization.id, 'ended')
    await checkout(organization.id, 'failed')
    await checkout(organization.id, 'replaced', 'CANCELLED')
    expect((await admin().getOrganizationClosureTarget(platformAdmin, organization.id))?.hasLiveSubscription).toBe(false)
    await expect(admin().closeOrganization(platformAdmin, organization.id, 'Placeholder reason')).resolves.toEqual({ slug: organization.slug })
    // Billing records stay.
    expect(await run(`select 1 from public.subscription_checkouts where company_id = $1`, [organization.id])).toHaveLength(4)
  })

  it('is for platform administrators only', async () => {
    const organization = await company()
    await expect(admin().closeOrganization(member, organization.id, 'Placeholder reason')).rejects.toThrow('admin_forbidden')
    await expect(admin().getOrganizationClosureTarget(member, organization.id)).rejects.toThrow('admin_forbidden')
    expect(await audits(organization.id, 'organization.closed')).toHaveLength(0)
  })

  it('reopens a closed organization, audited, and brings its page and search entry back', async () => {
    const organization = await company()
    await admin().closeOrganization(platformAdmin, organization.id, 'Placeholder reason')
    await expect(admin().reopenOrganization(platformAdmin, organization.id, 'Placeholder reopen')).resolves.toEqual({ slug: organization.slug })
    expect((await workspace().getPublicBySlug(organization.slug))?.id).toBe(organization.id)
    expect(await searchVisibility(organization.id)).toBe('public')
    expect(await audits(organization.id, 'organization.reopened')).toEqual([{ actor_id: platformAdmin, metadata: { reason: 'Placeholder reopen', source: 'admin' } }])
    await expect(admin().reopenOrganization(platformAdmin, organization.id, 'Again')).rejects.toThrow('organization_not_closed')
  })
})

describe('data fix: close the "Anchor Sandbox" test organization', () => {
  const name = 'Anchor Sandbox'
  // 00:30 on 3 Dec in India is still 2 Dec in UTC: the match is by the India date.
  const createdOnThirdInIndia = '2026-12-03T00:30:00+05:30'

  it('closes exactly the one match made by a platform administrator, once', async () => {
    await expect(runDataFix()).rejects.toThrow('org_closure_no_match')

    const otherDay = await company({ name, createdAt: '2026-12-02T23:30:00+05:30' })
    await expect(runDataFix()).rejects.toThrow('org_closure_no_match')

    const notAdmin = await company({ name, createdBy: member, createdAt: createdOnThirdInIndia })
    const twin = await company({ name, createdBy: member, createdAt: '2026-12-03T18:00:00+05:30' })
    await expect(runDataFix()).rejects.toThrow('org_closure_more_than_one_match')
    await run(`delete from public.companies where id = $1`, [twin.id])
    await expect(runDataFix()).rejects.toThrow('org_closure_creator_not_platform_admin')
    await run(`delete from public.companies where id = $1`, [notAdmin.id])

    const target = await company({ name, createdBy: platformAdmin, createdAt: createdOnThirdInIndia })
    await checkout(target.id, 'replaced')
    await expect(runDataFix()).rejects.toThrow('org_closure_live_cashfree_checkout')
    await run(`update public.subscription_checkouts set provider_status = 'CANCELLED' where company_id = $1`, [target.id])
    await checkout(target.id, 'cancelled')
    expect(await audits(target.id, 'organization.closed')).toHaveLength(0)

    await runDataFix()
    const stored = (await run(`select closed_by, closed_reason, closed_at is not null as closed from public.companies where id = $1`, [target.id]))[0]
    expect(stored).toEqual({ closed_by: platformAdmin, closed_reason: 'Test organization for the live Cashfree test (owner request, 3 Dec)', closed: true })
    expect(await audits(target.id, 'organization.closed')).toEqual([{
      actor_id: platformAdmin,
      metadata: { reason: 'Test organization for the live Cashfree test (owner request, 3 Dec)', source: 'data_fix' },
    }])
    expect(await searchVisibility(target.id)).toBe('hidden')
    expect(await workspace().getPublicBySlug(target.slug)).toBeNull()
    // Billing records stay; the organization on another day is untouched.
    expect(await run(`select 1 from public.subscription_checkouts where company_id = $1`, [target.id])).toHaveLength(2)
    expect((await run(`select closed_at from public.companies where id = $1`, [otherDay.id]))[0]!.closed_at).toBeNull()

    // A second run changes nothing.
    await runDataFix()
    expect(await audits(target.id, 'organization.closed')).toHaveLength(1)
  })
})
