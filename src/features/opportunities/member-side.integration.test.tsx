// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

const { createMediaDownloadUrl } = vi.hoisted(() => ({ createMediaDownloadUrl: vi.fn(async (input: { key: string }) => `https://storage.example.com/read/${input.key}`) }))
vi.mock('@/lib/aws/storage', () => ({ createMediaReadUrl: vi.fn(async () => 'https://storage.example.com/image'), createMediaDownloadUrl }))
vi.mock('@/lib/db/client', async () => (await import('./test-app')).databaseModule)
vi.mock('@/features/auth/aws-queries', async () => (await import('./test-app')).authModule)
vi.mock('@/features/auth/queries', async () => (await import('./test-app')).authModule)
vi.mock('@/features/admin/mfa-gate', async () => (await import('./test-app')).mfaModule)
vi.mock('next/navigation', async () => (await import('./test-app')).navigationModule)
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

import BrowsePage from '@/app/(app)/opportunities/page'
import ListingPage, { metadata as listingMetadata } from '@/app/(app)/opportunities/[slug]/page'
import ListYourBusinessPage from '@/app/(app)/opportunities/list-your-business/page'
import RequestsPage from '@/app/(app)/opportunities/requests/page'
import { GET as openDocument } from '@/app/api/opportunities/documents/[documentId]/route'
import type { DatabaseQueryClient } from '@/lib/db/client'
import { createMessagingRepositoryForClient } from '@/features/messaging/repository'
import { createProductionMessagingService } from '@/features/messaging/service'
import { createNotificationQueries } from '@/features/notifications/queries'
import { createNotificationRepository } from '@/features/notifications/repository'
import { getOpportunityContact } from './conversation-repository'
import { reportOpportunityAction, sendInterestAction, withdrawInterestAction } from './member-actions'
import { testApp } from './test-app'
import { billingWorld } from './test-billing'
import { FAKE_CIN, FAKE_GSTIN, opportunitiesWorld } from './test-fixtures'
import { pageHtml } from './test-render'
import { APPLY_COPY, BROWSE_COPY, CONVERSATION_LINE, ERROR_COPY, HELP_COPY, INTEREST_COPY, LIST_BUSINESS_COPY, NOTIFICATION_COPY, OPPORTUNITY_NOTICE, OPPORTUNITY_NOTICE_VERSION, REQUESTS_COPY } from './wording'

let db: TestDatabase
let world: ReturnType<typeof opportunitiesWorld>
let billing: ReturnType<typeof billingWorld>
let org: Awaited<ReturnType<ReturnType<typeof opportunitiesWorld>['organization']>>
let admin: string
let contact: string
let paid: string
let monthly: string
let trial: string
let proOwner: string
let free: string
let listing: { id: string; slug: string }
let shownDocument: string
let hiddenDocument: string
let certificate: string

const TITLE = 'Placeholder Harbour listing'

/** On a paid yearly plan: the members who can apply. */
async function paidMember(name: string) {
  const id = await world.profile(name)
  await billing.pay(id, 'year')
  return id
}

beforeAll(async () => {
  db = await createTestDatabase()
  testApp.use(db)
  world = opportunitiesWorld(db)
  billing = billingWorld(db)
  admin = await world.administrator()
  org = await world.organization()
  contact = await world.profile('Contact')
  await world.join(org.id, contact)
  paid = await paidMember('Paid')
  trial = await world.profile('Trial')
  await billing.freeTrial(trial)
  monthly = await world.profile('Monthly')
  await billing.pay(monthly, 'month')
  const proOrg = await world.organization()
  await billing.charge(await billing.approve({ kind: 'company', companyId: proOrg.id }, 'year'))
  proOwner = proOrg.owner
  free = await world.profile('Free')

  const id = await world.listings.createDraft(org.owner, org.id, (await import('./test-fixtures')).listingContent({ title: TITLE, contactProfileId: contact, gstin: FAKE_GSTIN }))
  await world.addDocument(org.owner, org.id, id, 'shown-placeholder.pdf')
  await world.addDocument(org.owner, org.id, id, 'hidden-placeholder.pdf')
  const documents = (await world.listings.getForManager(org.owner, org.id, id))!.working!.documents
  await world.listings.setDocumentVisibility(org.owner, id, documents[0]!.id, true)
  await world.addCertificate(org.owner, org.id, id)
  await world.listings.submit(org.owner, id)
  await world.approve(admin, id, { featured: true })
  const live = await world.query(`select d.id, d.file_name from public.opportunity_documents d join public.opportunities o on o.live_version_id = d.version_id where o.id = $1`, [id])
  shownDocument = String(live.find((row) => row.file_name === 'shown-placeholder.pdf')!.id)
  hiddenDocument = String(live.find((row) => row.file_name === 'hidden-placeholder.pdf')!.id)
  certificate = String(live.find((row) => row.file_name === 'placeholder-certificate.pdf')!.id)
  const [row] = await world.query(`select slug from public.opportunities where id = $1`, [id])
  listing = { id, slug: String(row!.slug) }
}, 120_000)
afterAll(async () => { await db.close() })
beforeEach(async () => {
  await world.query(`delete from public.opportunity_conversations`)
  await world.query(`delete from public.opportunity_interests`)
  await world.query(`delete from public.opportunity_reports`)
  await world.query(`delete from public.notifications`)
  await world.setMode('on')
})

const browse = (params: Record<string, string> = {}) => pageHtml(() => BrowsePage({ searchParams: Promise.resolve(params) }))
const page = (slug = listing.slug) => pageHtml(() => ListingPage({ params: Promise.resolve({ slug }) }))
const requests = () => pageHtml(() => RequestsPage())
const open = (documentId: string) => openDocument(new Request('https://example.com'), { params: Promise.resolve({ documentId }) })
const interest = (extra: object = {}) => ({ opportunityId: listing.id, note: '', noticeAccepted: true, noticeVersion: OPPORTUNITY_NOTICE_VERSION, ...extra })
const report = () => reportOpportunityAction({ opportunityId: listing.id, reason: 'misleading', details: '' })
/** Anything that belongs to the listing and must not reach someone without access. */
const LISTING_DATA = [TITLE, 'made-up harbour cafe', 'Placeholder Harbour 1', 'Placeholder Contact', 'Placeholder City', '1,00,000', 'shown-placeholder.pdf', FAKE_CIN, FAKE_GSTIN]

function expectNoListingData(html: string) {
  for (const value of LISTING_DATA) expect(html).not.toContain(value)
}

describe('who can browse', () => {
  const BLOCKED_BUTTON = `>${INTEREST_COPY.button}</button>`

  it('shows a member on a paid yearly plan everything, never the registration numbers or a hidden document', async () => {
    testApp.signIn(paid)
    const list = await browse()
    expect(list).toContain(TITLE)
    const html = await page()
    for (const expected of [TITLE, OPPORTUNITY_NOTICE.slice(0, 40), INTEREST_COPY.button, 'shown-placeholder.pdf', 'Placeholder Contact', 'Checked by Sea N Shore', 'Report']) expect(html).toContain(expected)
    for (const hidden of [FAKE_CIN, FAKE_GSTIN, 'hidden-placeholder.pdf', hiddenDocument, 'placeholder-certificate.pdf', certificate]) {
      expect(html).not.toContain(hidden)
      expect(list).not.toContain(hidden)
    }
    expect((await open(shownDocument)).status).toBe(302)
    expect((await open(hiddenDocument)).status).toBe(404)
    expect((await open(certificate)).status).toBe(404)
  })

  it.each(['free', 'monthly', 'trial', 'proOwner'] as const)('shows the list and the listing to a member who cannot apply (%s), without its documents, and refuses the request on the server', async (kind) => {
    testApp.signIn({ free, monthly, trial, proOwner }[kind])
    expect(await browse()).toContain(TITLE)
    const html = await page()
    for (const expected of [TITLE, 'Placeholder Contact', BLOCKED_BUTTON, APPLY_COPY.documents(1), 'Report']) expect(html).toContain(expected)
    for (const hidden of [FAKE_CIN, FAKE_GSTIN, 'shown-placeholder.pdf', shownDocument, 'hidden-placeholder.pdf', hiddenDocument, certificate]) expect(html).not.toContain(hidden)
    for (const document of [shownDocument, hiddenDocument, certificate]) expect((await open(document)).status).toBe(404)
    expect(await sendInterestAction(interest())).toMatchObject({ ok: false, code: 'yearly_needed', error: ERROR_COPY.yearly_needed })
    expect(await world.query(`select 1 from public.opportunity_interests`)).toEqual([])
    expect(await report()).toEqual({ ok: true })
  })

  it('lets a monthly member send a request and open the documents once the yearly auto-pay is approved, and stops when they cancel it', async () => {
    const switching = await world.profile('Switching')
    await billing.pay(switching, 'month')
    testApp.signIn(switching)
    expect(await sendInterestAction(interest())).toMatchObject({ ok: false, code: 'yearly_needed' })
    const yearly = await billing.approve({ kind: 'profile', profileId: switching }, 'year', { startsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) })
    expect((await open(shownDocument)).status).toBe(302)
    await billing.cancel(yearly)
    expect((await open(shownDocument)).status).toBe(404)
    expect(await sendInterestAction(interest())).toMatchObject({ ok: false, code: 'yearly_needed' })
    await billing.status(await billing.approve({ kind: 'profile', profileId: switching }, 'year', { startsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) }), 'ACTIVE')
    expect(await sendInterestAction(interest())).toEqual({ ok: true })
    await world.query(`delete from public.opportunity_interests where member_profile_id = $1`, [switching])
  })

  it('does not read the billing state for a member who can apply, or has nothing left to press', async () => {
    const billingReads = async () => (await testApp.statementsOf(page)).filter((sql) => /plan_trials|status in \('created'/.test(sql)).length
    testApp.signIn(paid)
    expect(await billingReads()).toBe(0)
    testApp.signIn(org.owner)
    expect(await billingReads()).toBe(0)
    testApp.signIn(free)
    expect(await billingReads()).toBeGreaterThan(0)
  })

  it('answers not found and refuses everything while the section is off, or on for administrators only', async () => {
    for (const mode of ['off', 'admins'] as const) {
      await world.setMode(mode)
      for (const viewer of [paid, trial, free, org.owner, contact]) {
        testApp.signIn(viewer)
        for (const show of [browse, page, requests]) expect(await show()).toBe('[NOT_FOUND]')
        for (const result of [await sendInterestAction(interest()), await withdrawInterestAction(crypto.randomUUID()), await report()]) expect(result).toMatchObject({ ok: false, code: 'unavailable' })
        expect((await open(shownDocument)).status).toBe(404)
      }
    }
    // An administrator tests in "admins", under the same rule for applying as everyone.
    testApp.signIn(admin)
    expect(await browse()).toContain(TITLE)
    expect(await sendInterestAction(interest())).toMatchObject({ ok: false, code: 'yearly_needed' })
    const tester = await world.administrator('Paid tester')
    await billing.pay(tester, 'year')
    testApp.signIn(tester)
    expect(await sendInterestAction(interest())).toEqual({ ok: true })
  })

  it('gives suspended accounts and visitors nothing', async () => {
    const suspended = await paidMember('Suspended')
    await world.query(`update public.profiles set account_status = 'suspended' where id = $1`, [suspended])
    for (const viewer of [suspended, null]) {
      testApp.signIn(viewer)
      for (const show of [browse, page, requests]) expect(await show()).toBe('[Authentication required.]')
      for (const result of [await sendInterestAction(interest()), await report()]) expect(result).toMatchObject({ ok: false, code: 'signed_out' })
      expect((await open(shownDocument)).status).toBe(401)
    }
  })

  it('shows a restricted account no listing, paid plan or not', async () => {
    const restricted = await paidMember('Restricted')
    await world.query(`update public.profiles set account_status = 'restricted' where id = $1`, [restricted])
    testApp.signIn(restricted)
    for (const show of [browse, page, () => page('no-such-listing')]) {
      let html = ''
      const statements = await testApp.statementsOf(async () => { html = await show() })
      expect(html).toContain(BROWSE_COPY.accountLimited)
      expectNoListingData(html)
      expect(statements.filter((sql) => /public\.opportunit/.test(sql) && !/to_regclass/.test(sql))).toEqual([])
    }
    expect(await page()).toBe(await page('no-such-listing'))
    for (const result of [await sendInterestAction(interest()), await report()]) expect(result).toMatchObject({ ok: false, code: 'account_limited' })
    expect((await open(shownDocument)).status).toBe(404)
  })

  it('hides the listing when the member and its contact person or owner blocked one another, either way', async () => {
    for (const [index, pair] of [[0, contact], [1, contact], [0, org.owner], [1, org.owner]].entries()) {
      const member = await paidMember(`Blocked ${index}`)
      const other = String(pair[1])
      await (pair[0] === 0 ? world.block(member, other) : world.block(other, member))
      testApp.signIn(member)
      expectNoListingData(await browse())
      expect(await page()).toBe('[NOT_FOUND]')
      expect((await open(shownDocument)).status).toBe(404)
      expect(await sendInterestAction(interest())).toMatchObject({ ok: false, code: 'not_found' })
      expect(await report()).toMatchObject({ ok: false, code: 'not_found' })
    }
  })

  it('filters, and says so when nothing matches', async () => {
    testApp.signIn(paid)
    expect(await browse({ type: 'franchise', sector: 'Food and beverages', city: 'example bay', money: '500000' })).toContain(TITLE)
    expect(await browse({ type: 'dealership' })).toContain('Nothing matches these filters.')
    expect(await browse({ type: 'nonsense', money: '7' })).toContain(TITLE)
  })

  it('keeps search engines out and the listing’s name out of the page title', () => {
    expect(listingMetadata).toMatchObject({ title: 'Opportunities', robots: { index: false, follow: false } })
  })
})

describe('“List your business”', () => {
  const start = () => pageHtml(() => ListYourBusinessPage())
  const BUTTON = 'href="/opportunities/list-your-business"'

  it('is on the page for every active member, free ones too, and only while the section is open', async () => {
    for (const viewer of [free, paid, org.owner]) {
      testApp.signIn(viewer)
      expect(await browse()).toContain(BUTTON)
    }
    const restricted = await world.profile('Restricted business', 'restricted')
    testApp.signIn(restricted)
    expect(await browse()).not.toContain(BUTTON)
    expect(await start()).toBe('[NOT_FOUND]')
    testApp.signIn(null)
    expect(await start()).toBe('[Authentication required.]')
    for (const mode of ['off', 'admins'] as const) {
      await world.setMode(mode)
      testApp.signIn(free)
      expect(await start()).toBe('[NOT_FOUND]')
    }
  })

  it('goes straight to New listing for one verified organization, for its owner and administrators', async () => {
    const administrator = await world.profile('Organization administrator')
    await world.join(org.id, administrator, 'administrator')
    for (const viewer of [org.owner, administrator]) {
      testApp.signIn(viewer)
      expect(await start()).toBe(`[REDIRECT /organizations/${org.slug}/opportunities/new]`)
    }
  })

  it('goes to the Opportunities page of the only organization while it is not verified', async () => {
    const waiting = await world.organization({ verified: false })
    testApp.signIn(waiting.owner)
    expect(await start()).toBe(`[REDIRECT /organizations/${waiting.slug}/opportunities]`)
  })

  it('lets a member with several choose, and says which one is not verified yet', async () => {
    const [first, waiting, closed, foreign] = [await world.organization(), await world.organization({ verified: false }), await world.organization(), await world.organization()]
    for (const other of [waiting, closed]) await world.join(other.id, first.owner, 'administrator')
    await world.join(foreign.id, first.owner, 'member')
    await world.query(`update public.companies set closed_at = now(), closed_reason = 'Placeholder reason' where id = $1`, [closed.id])
    testApp.signIn(first.owner)
    const html = await start()
    expect(html).toContain(LIST_BUSINESS_COPY.chooseTitle)
    expect(html).toContain(`href="/organizations/${first.slug}/opportunities/new"`)
    expect(html).toContain(`href="/organizations/${waiting.slug}/opportunities"`)
    expect(html).toContain(LIST_BUSINESS_COPY.notVerified)
    for (const other of [closed, foreign]) expect(html).not.toContain(other.slug)
    expect(html).toContain('href="/organizations/register"')
    expect(html).toContain(LIST_BUSINESS_COPY.registerAnother)
  })

  it('explains how to start to a member who manages none, an ordinary team member too', async () => {
    const teamMember = await world.profile('Team member')
    await world.join(org.id, teamMember)
    for (const viewer of [free, teamMember]) {
      testApp.signIn(viewer)
      const html = await start()
      for (const text of [LIST_BUSINESS_COPY.noneText, ...LIST_BUSINESS_COPY.steps, 'href="/organizations/register"']) expect(html).toContain(text)
      expect(html).not.toContain(LIST_BUSINESS_COPY.chooseTitle)
      expectNoListingData(html)
    }
  })
})

describe('“I’m interested”', () => {
  it('needs the notice, accepted in its present wording', async () => {
    testApp.signIn(paid)
    for (const missing of [{ noticeAccepted: false }, { noticeVersion: '2020-01-01' }]) expect(await sendInterestAction(interest(missing))).toMatchObject({ ok: false, code: 'notice_needed' })
    expect(await sendInterestAction(interest({ note: 'x'.repeat(501) }))).toMatchObject({ ok: false, code: 'incomplete' })
    expect(await sendInterestAction(interest({ note: 'Placeholder note' }))).toEqual({ ok: true })
    const [saved] = await world.query(`select note, notice_version, notice_text, notice_accepted_at from public.opportunity_interests`)
    expect(saved).toMatchObject({ note: 'Placeholder note', notice_version: OPPORTUNITY_NOTICE_VERSION, notice_text: OPPORTUNITY_NOTICE, notice_accepted_at: expect.any(Date) })
    expect(await sendInterestAction(interest())).toMatchObject({ ok: false, code: 'already_open' })
    expect(await page()).toContain(INTEREST_COPY.waiting)
  })

  it('refuses the organization’s own people', async () => {
    const colleague = await paidMember('Colleague')
    await world.join(org.id, colleague)
    testApp.signIn(colleague)
    expect(await page()).toContain(INTEREST_COPY.ownOrganization)
    expect(await sendInterestAction(interest())).toMatchObject({ ok: false, code: 'own_organization' })
  })

  it('tells a declined member when they can ask again, instead of the button', async () => {
    testApp.signIn(paid)
    await sendInterestAction(interest())
    const [row] = await world.query(`select id from public.opportunity_interests`)
    await world.interests.decide(org.owner, String(row!.id), 'declined')
    const html = await page()
    expect(html).toContain('You can ask again after')
    expect(html).not.toContain(`>${INTEREST_COPY.button}</button>`)
    expect(await sendInterestAction(interest())).toMatchObject({ ok: false, code: 'declined_recently', error: ERROR_COPY.declined_recently })
    await world.query(`update public.opportunity_interests set decided_at = now() - interval '31 days'`)
    expect(await page()).toContain(`>${INTEREST_COPY.button}</button>`)
    expect(await sendInterestAction(interest())).toMatchObject({ ok: true })
  })

  it('lists the member’s own requests and lets only them withdraw a waiting one', async () => {
    testApp.signIn(paid)
    await sendInterestAction(interest())
    const html = await requests()
    expect(html).toContain(TITLE)
    // Help opens the site's support form with the listing's name; it is for Sea N Shore, not for the deal.
    expect(html).toContain(HELP_COPY.text)
    expect(html).toContain(`/contact?${new URLSearchParams({ topic: 'other', listing: TITLE })}#contact-form`.replaceAll('&', '&amp;'))
    const [row] = await world.query(`select id from public.opportunity_interests`)
    testApp.signIn(trial)
    expect(await requests()).not.toContain(TITLE)
    expect(await withdrawInterestAction(String(row!.id))).toMatchObject({ ok: false, code: 'not_found' })
    testApp.signIn(paid)
    expect(await withdrawInterestAction(String(row!.id))).toEqual({ ok: true })
    expect(await withdrawInterestAction(String(row!.id))).toMatchObject({ ok: false, code: 'request_answered' })
  })

  it('still shows a member whose plan ended their request and its listing, and lets them withdraw it', async () => {
    const lapsed = await paidMember('Lapsed')
    testApp.signIn(lapsed)
    await sendInterestAction(interest())
    await world.query(`update public.account_subscriptions set status = 'expired' where profile_id = $1`, [lapsed])
    const html = await requests()
    expect(html).toContain('Waiting')
    expect(html).toContain(TITLE)
    expect(await page()).toContain(INTEREST_COPY.waiting)
    await world.query(`update public.profiles set account_status = 'restricted' where id = $1`, [lapsed])
    const restricted = await requests()
    expect(restricted).toContain(REQUESTS_COPY.hiddenListing)
    expect(restricted).toContain('/contact?topic=other#contact-form')
    expectNoListingData(restricted)
    const [row] = await world.query(`select id from public.opportunity_interests where member_profile_id = $1`, [lapsed])
    expect(await withdrawInterestAction(String(row!.id))).toEqual({ ok: true })
  })
})

describe('the conversation after a business accepts', () => {
  const messaging = createProductionMessagingService()
  const write = (from: string, conversationId: string) => messaging.sendMessage(from, { conversationId, clientMessageId: crypto.randomUUID(), body: 'Placeholder message' })

  async function accepted(name: string) {
    const member = await paidMember(name)
    const { interestId } = await world.interests.send(member, { opportunityId: listing.id, note: null })
    const { conversationId } = await world.interests.decide(contact, interestId, 'accepted')
    return { member, conversationId: conversationId!, interestId }
  }

  it('lets both write although they are not connected, and shows why it opened', async () => {
    const { member, conversationId } = await accepted('Writer')
    await write(member, conversationId)
    await write(contact, conversationId)
    expect(await getOpportunityContact(conversationId, member)).toEqual({ recruiterProfileId: contact, line: CONVERSATION_LINE.member })
    expect(await getOpportunityContact(conversationId, contact)).toEqual({ recruiterProfileId: contact, line: CONVERSATION_LINE.business })
    testApp.signIn(member)
    expect(await page()).toContain(`/messages/${conversationId}`)
  })

  it('still refuses after a block or once the member chose “Nobody”', async () => {
    const blocked = await accepted('Blocker')
    await world.block(blocked.member, contact)
    for (const from of [blocked.member, contact]) await expect(write(from, blocked.conversationId)).rejects.toThrow('messaging_not_allowed')

    const quiet = await accepted('Quiet')
    await world.query(`insert into public.member_preferences (profile_id, message_permission) values ($1, 'nobody') on conflict (profile_id) do update set message_permission = 'nobody'`, [quiet.member])
    for (const from of [quiet.member, contact]) await expect(write(from, quiet.conversationId)).rejects.toThrow('messaging_not_allowed')
  })

  it('stops the business side, not the member, when that person no longer answers for the organization', async () => {
    const { member, conversationId } = await accepted('Stayer')
    await world.query(`delete from public.company_members where company_id = $1 and user_id = $2`, [org.id, contact])
    await expect(write(contact, conversationId)).rejects.toThrow('messaging_not_allowed')
    await write(member, conversationId)
    await world.join(org.id, contact)
  })

  it('loosens nothing else: strangers still cannot start or continue a conversation', async () => {
    const stranger = await paidMember('Stranger')
    await expect(messaging.startDirectConversation(contact, stranger)).rejects.toThrow('messaging_not_allowed')
    // A conversation nobody opened by accepting a request keeps the ordinary rules.
    const plain = await createMessagingRepositoryForClient(db.client as unknown as DatabaseQueryClient).insertDirectConversation(contact, stranger)
    for (const from of [stranger, contact]) await expect(write(from, plain)).rejects.toThrow('messaging_not_allowed')
  })
})

describe('notifications', () => {
  const notificationsOf = (profileId: string) => createNotificationQueries({
    requireUser: async () => ({ id: profileId }), repository: createNotificationRepository(), getProfiles: async () => [],
  }).getNotifications()

  it('tells the owner and the contact person about a request, and the member about the answer without naming the listing', async () => {
    const { interestId } = await world.interests.send(paid, { opportunityId: listing.id, note: null })
    for (const recipient of [org.owner, contact]) {
      expect(await notificationsOf(recipient)).toEqual([expect.objectContaining({
        type: 'opportunity_interest_received', message: NOTIFICATION_COPY.interestReceived(TITLE), destination: `/organizations/${org.slug}/opportunities/${listing.id}`,
      })])
    }
    await world.interests.decide(org.owner, interestId, 'declined')
    expect(await notificationsOf(paid)).toEqual([expect.objectContaining({ message: NOTIFICATION_COPY.interestDeclined, destination: '/opportunities/requests', actor: null })])
  })
})
