// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

vi.mock('@/lib/aws/storage', () => ({ createMediaReadUrl: vi.fn(async () => 'https://storage.example.com/image') }))
vi.mock('@/lib/db/client', async () => (await import('./test-app')).databaseModule)
vi.mock('@/features/auth/aws-queries', async () => (await import('./test-app')).authModule)
vi.mock('@/features/auth/queries', async () => (await import('./test-app')).authModule)
vi.mock('@/features/admin/mfa-gate', async () => (await import('./test-app')).mfaModule)
vi.mock('next/navigation', async () => (await import('./test-app')).navigationModule)
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

import QueuePage from '@/app/(app)/admin/opportunities/page'
import ReviewPage from '@/app/(app)/admin/opportunities/[opportunityId]/page'
import { decideListingAction, resolveListingReportsAction, setListingFeaturedAction, takeDownListingAction } from './admin-actions'
import { REVIEW_CHECKS } from './options'
import { testApp } from './test-app'
import { FAKE_CIN, listingContent, opportunitiesWorld } from './test-fixtures'
import { pageHtml } from './test-render'
import { ERROR_COPY, REVIEW_COPY } from './wording'

let db: TestDatabase
let world: ReturnType<typeof opportunitiesWorld>
let admin: string
let org: Awaited<ReturnType<ReturnType<typeof opportunitiesWorld>['organization']>>
let waiting: string

beforeAll(async () => {
  db = await createTestDatabase()
  testApp.use(db)
  world = opportunitiesWorld(db)
  admin = await world.administrator()
  org = await world.organization()
}, 120_000)
afterAll(async () => { await db.close() })
beforeEach(async () => {
  await world.setMode('on')
  waiting = await world.submittedListing(org, { title: 'Placeholder waiting listing', trackRecord: 'We offer equity to partners.' })
  testApp.signIn(admin)
})

const queue = (show = 'waiting') => pageHtml(() => QueuePage({ searchParams: Promise.resolve({ show }) }))
const reviewPage = (id = waiting) => pageHtml(() => ReviewPage({ params: Promise.resolve({ opportunityId: id }) }))
const idle = { status: 'idle' } as const

async function decision(entries: Record<string, string>) {
  const listing = (await world.reviews.get(admin, waiting))!.listing
  const data = new FormData()
  data.append('versionId', listing.working!.id)
  data.append('submittedAt', listing.working!.submittedAt!)
  for (const [key, value] of Object.entries(entries)) data.append(key, value)
  return data
}
const reason = (text: string) => { const data = new FormData(); data.append('reason', text); return data }
const approval = (checks: readonly string[] = REVIEW_CHECKS) => decision({ decision: 'approve', termMonths: '6', featured: 'on', ...Object.fromEntries(checks.map((check) => [`check_${check}`, 'on'])) })

describe('Admin › Opportunities', () => {
  it('shows the reviewer the full listing, the registration number, the warning and the checklist', async () => {
    expect(await queue()).toContain('Shares warning')
    const html = await reviewPage()
    expect(html).toContain(FAKE_CIN)
    expect(html).toContain(REVIEW_COPY.warningTitle)
    expect(html).toContain('equity')
    expect(html).toContain('Not a public offer')
  })

  it('opens the certificate, and shows the contact person’s profile and role in the organization', async () => {
    const contact = await world.profile('Review Founder')
    await world.query(`update public.profiles set slug = 'placeholder-review-founder', headline = 'Made-up founder' where id = $1`, [contact])
    await world.join(org.id, contact, 'administrator')
    const id = await world.submittedListing(org, { contactProfileId: contact })
    const html = await reviewPage(id)
    const certificate = (await world.reviews.get(admin, id))!.listing.working!.certificate!
    expect(html).toContain(`/api/opportunities/documents/${certificate.id}`)
    expect(html).toContain('placeholder-certificate.pdf')
    expect(html).toContain('/people/placeholder-review-founder')
    expect(html).toContain('Made-up founder')
    expect(html).toContain('Administrator')
    expect(html).toContain(REVIEW_COPY.needMore)
    await world.query(`delete from public.company_members where company_id = $1 and user_id = $2`, [org.id, contact])
    expect(await reviewPage(id)).toContain(REVIEW_COPY.contactGone)
  })

  it('is closed to everyone who is not a platform administrator, and to administrators while the section is off', async () => {
    const data = await approval()
    const refusals = async () => {
      for (const page of [queue, reviewPage]) expect(await page()).toMatch(/^\[(NOT_FOUND|Authentication required\.)\]$/)
      for (const result of [
        await decideListingAction(waiting, idle, data), await takeDownListingAction(waiting, idle, reason('Placeholder')),
        await setListingFeaturedAction(waiting, true), await resolveListingReportsAction(waiting),
      ]) expect(result.status).toBe('error')
    }
    const suspended = await world.administrator('Suspended')
    await world.query(`update public.profiles set account_status = 'suspended' where id = $1`, [suspended])
    for (const viewer of [org.owner, await world.profile('Outsider'), suspended, null]) {
      testApp.signIn(viewer)
      await refusals()
    }
    testApp.signIn(admin)
    await world.setMode('off')
    await refusals()
    await world.setMode('admins')
    expect(await queue()).toContain('Placeholder waiting listing')
    expect((await world.reviews.get(admin, waiting))!.listing.status).toBe('submitted')
  })

  it('approves only with all four checks, for the chosen time, and audits it', async () => {
    expect(await decideListingAction(waiting, idle, await approval(REVIEW_CHECKS.slice(1)))).toEqual({ status: 'error', message: ERROR_COPY.checklist_needed })
    expect((await decideListingAction(waiting, idle, await approval())).status).toBe('success')
    const { listing } = (await world.reviews.get(admin, waiting))!
    expect(listing).toMatchObject({ status: 'approved', termMonths: 6, featured: true })
    const [entry] = await world.query(`select action, actor_id, metadata from public.audit_events where target_id = $1 order by created_at desc limit 1`, [waiting])
    expect(entry).toMatchObject({ action: 'opportunity.approved', actor_id: admin })
    expect((await setListingFeaturedAction(waiting, false)).status).toBe('success')
    expect((await takeDownListingAction(waiting, idle, reason('  '))).message).toBe(ERROR_COPY.reason_needed)
    expect((await takeDownListingAction(waiting, idle, reason('Placeholder reason'))).status).toBe('success')
    expect(await reviewPage()).toContain('Placeholder reason')
  })

  it('says that approving an edit keeps the end date, and offers no length until the listing has expired', async () => {
    expect(await reviewPage()).toContain('name="termMonths"')
    expect(await reviewPage()).toContain(REVIEW_COPY.newPeriod)
    const live = await world.liveListing(admin, org)
    await world.query(`update public.opportunities set expires_at = now() + interval '20 days' where id = $1`, [live.id])
    const endDate = async () => (await world.query(`select expires_at from public.opportunities where id = $1`, [live.id]))[0]!.expires_at
    const before = await endDate()
    await world.listings.startEdit(org.owner, live.id)
    await world.listings.saveDraft(org.owner, live.id, listingContent({ contactProfileId: org.owner }))
    await world.listings.submit(org.owner, live.id)
    waiting = live.id
    const html = await reviewPage()
    expect(html).toContain(REVIEW_COPY.endDateKept)
    expect(html).not.toContain('name="termMonths"')

    const approve = (extra: Record<string, string> = {}) => decision({ decision: 'approve', ...Object.fromEntries(REVIEW_CHECKS.map((check) => [`check_${check}`, 'on'])), ...extra })
    await world.query(`update public.opportunities set expires_at = now() - interval '1 minute' where id = $1`, [live.id])
    expect((await decideListingAction(waiting, idle, await approve())).message).toBe(ERROR_COPY.review_changed)
    expect(await reviewPage()).toContain('name="termMonths"')
    await world.query(`update public.opportunities set expires_at = $2 where id = $1`, [live.id, before])
    // A length sent anyway, from an old page, changes nothing.
    expect((await decideListingAction(waiting, idle, await approve({ termMonths: '6' }))).status).toBe('success')
    expect(await endDate()).toEqual(before)
  })

  it('asks for a reason to send back or reject', async () => {
    expect((await decideListingAction(waiting, idle, await decision({ decision: 'changes', reason: '' }))).message).toBe(ERROR_COPY.reason_needed)
    expect((await decideListingAction(waiting, idle, await decision({ decision: 'changes', reason: 'Add the city.' }))).status).toBe('success')
    expect((await world.reviews.get(admin, waiting))!.listing).toMatchObject({ status: 'changes_requested', working: { reviewReason: 'Add the city.' } })
  })

  it('does not decide on a version that was sent again since the page was opened', async () => {
    const opened = await approval()
    await world.listings.takeBack(org.owner, waiting)
    await world.listings.submit(org.owner, waiting)
    expect((await decideListingAction(waiting, idle, opened)).message).toBe(ERROR_COPY.review_changed)
  })
})
