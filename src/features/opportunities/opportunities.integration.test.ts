import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createMessagingRepository } from '@/features/messaging/repository'
import { exportOpportunityData } from './account-data'
import { createOpportunityConversationRepository } from './conversation-repository'
import { REVIEW_CHECKS } from './options'
import { opportunitiesModeCache, opportunitiesOpenFor, opportunitiesOpenNow, readOpportunitiesMode } from './switch'
import { FAKE_CIN, FAKE_GSTIN, FAKE_LLPIN, FAKE_UDYAM, listingContent, opportunitiesWorld } from './test-fixtures'
import { CERTIFICATE_MISSING, OPPORTUNITY_NOTICE, OPPORTUNITY_NOTICE_VERSION } from './wording'

/** What pages read through (switch.ts): counted, and made to fail, by the switch tests. */
const pageReads = vi.hoisted(() => ({ query: null as null | ((text: string, values?: readonly unknown[]) => Promise<Record<string, unknown>[]>) }))
vi.mock('@/lib/db/client', async (original) => ({
  ...await original<typeof import('@/lib/db/client')>(),
  query: (text: string, values?: readonly unknown[]) => pageReads.query!(text, values),
}))

/** Opportunities against the real schema (PGlite, every migration including 0128 and 0129). Made-up data only. */
let db: TestDatabase
let world: ReturnType<typeof opportunitiesWorld>
let reviewer: string

beforeAll(async () => {
  db = await createTestDatabase()
  world = opportunitiesWorld(db)
  reviewer = await world.administrator('Reviewer')
}, 120_000)
afterAll(async () => { await db?.close() })
beforeEach(async () => { await world.setMode('on') })

const code = (value: string) => expect.objectContaining({ name: 'OpportunityError', code: value })
const noticesFor = async (profileId: string) => (await world.query(`select notification_type::text as type, details, actor_id from public.notifications where recipient_id = $1 order by created_at, id`, [profileId]))

describe('the switch', () => {
  it('is off by default, for administrators only while testing, and on for everyone after that', async () => {
    const member = await world.profile('Switch Member')
    await world.query(`delete from public.site_settings where key = 'opportunities'`)
    expect(await readOpportunitiesMode(world.query)).toBe('off')
    expect(await opportunitiesOpenNow(reviewer, world.query)).toBe(false)
    await world.setMode('admins')
    expect(await opportunitiesOpenNow(reviewer, world.query)).toBe(true)
    expect(await opportunitiesOpenNow(member, world.query)).toBe(false)
    await world.setMode('on')
    expect(await opportunitiesOpenNow(member, world.query)).toBe(true)
  })

  it('is shared for pages for 30 seconds, asks for the role only while testing, and is read fresh by actions', async () => {
    const member = await world.profile('Cached Member')
    const statements: string[] = []
    pageReads.query = async (text, values) => { statements.push(text); return world.query(text, values) }
    // Only the setting is changed here, as another web task would see it: the shared copy stays.
    const saveElsewhere = (mode: string) => world.query(`update public.site_settings set value = $1::jsonb where key = 'opportunities'`, [JSON.stringify({ mode })])
    await world.setMode('off')
    for (let page = 0; page < 5; page += 1) expect(await opportunitiesOpenFor(member)).toBe(false)
    expect(statements).toHaveLength(1)
    expect(statements[0]).not.toContain('user_roles')

    await saveElsewhere('on')
    expect(await opportunitiesOpenFor(member)).toBe(false)
    expect(await opportunitiesOpenNow(member, world.query)).toBe(true)
    opportunitiesModeCache.clear()
    expect(await opportunitiesOpenFor(member)).toBe(true)

    await world.setMode('admins')
    statements.length = 0
    expect([await opportunitiesOpenFor(member), await opportunitiesOpenFor(reviewer), await opportunitiesOpenFor(member)]).toEqual([false, true, false])
    expect(statements.map((sql) => sql.includes('user_roles'))).toEqual([false, true, true, true])
  })

  it('does not keep a failed read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    opportunitiesModeCache.clear()
    pageReads.query = async () => { throw new Error('down') }
    expect(await opportunitiesOpenFor(reviewer)).toBe(false)
    pageReads.query = world.query
    expect(await opportunitiesOpenFor(reviewer)).toBe(true)
  })

  it('reads as off when the setting is damaged or the database fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await world.query(`update public.site_settings set value = '{"mode":"everyone"}' where key = 'opportunities'`)
    expect(await opportunitiesOpenNow(reviewer, world.query)).toBe(false)
    expect(await opportunitiesOpenNow(reviewer, async () => { throw new Error('down') })).toBe(false)
  })
})

describe('who can list', () => {
  it('owners and administrators of a verified, open organization, and nobody else', async () => {
    const org = await world.organization()
    const [admin, plain, pending, outsider, suspended] = await Promise.all([
      world.profile('Org Admin'), world.profile('Org Member'), world.profile('Pending Admin'), world.profile('Outsider'), world.profile('Suspended Admin', 'suspended'),
    ])
    await world.join(org.id, admin, 'administrator')
    await world.join(org.id, plain, 'member')
    await world.join(org.id, pending, 'administrator', false)
    await world.join(org.id, suspended, 'administrator')
    const id = await world.listings.createDraft(admin, org.id, listingContent())
    for (const actor of [plain, pending, outsider, suspended]) {
      await expect(world.listings.createDraft(actor, org.id, listingContent())).rejects.toEqual(code('not_allowed'))
      await expect(world.listings.saveDraft(actor, id, listingContent())).rejects.toEqual(code('not_allowed'))
      await expect(world.listings.submit(actor, id)).rejects.toEqual(code('not_allowed'))
      await expect(world.listings.discardDraft(actor, id)).rejects.toEqual(code('not_allowed'))
      await expect(world.listings.getForManager(actor, org.id, id)).rejects.toEqual(code('not_allowed'))
      await expect(world.listings.listForOrganization(actor, org.id)).rejects.toEqual(code('not_allowed'))
      expect(await world.listings.canManage(actor, org.id)).toBe(false)
    }
    const unverified = await world.organization({ verified: false })
    await expect(world.listings.createDraft(unverified.owner, unverified.id, listingContent())).rejects.toEqual(code('not_allowed'))
    await world.query(`update public.companies set closed_at = now(), closed_reason = 'Placeholder reason' where id = $1`, [org.id])
    await expect(world.listings.createDraft(admin, org.id, listingContent())).rejects.toEqual(code('not_allowed'))
  })

  it('cannot reach a listing through another organization', async () => {
    const [first, second] = [await world.organization(), await world.organization()]
    const id = await world.listings.createDraft(first.owner, first.id, listingContent())
    expect(await world.listings.getForManager(second.owner, second.id, id)).toBeNull()
  })

  it('needs a contact person from the organization', async () => {
    const org = await world.organization()
    const outsider = await world.profile('Not A Member')
    await expect(world.listings.createDraft(org.owner, org.id, listingContent({ contactProfileId: outsider }))).rejects.toEqual(code('contact_not_member'))
  })
})

describe('draft to live', () => {
  it('keeps an incomplete draft, and refuses to send it with a message for each field', async () => {
    const org = await world.organization()
    const id = await world.listings.createDraft(org.owner, org.id, listingContent({ title: '', cin: null, notAnOfferConfirmed: false }))
    await expect(world.listings.submit(org.owner, id)).rejects.toMatchObject({
      code: 'incomplete', fieldErrors: { title: expect.any(Array), contactProfileId: expect.any(Array), registrationKind: expect.any(Array), certificate: [CERTIFICATE_MISSING], notAnOfferConfirmed: expect.any(Array) },
    })
  })

  it('is not visible until approved, and only with all four checks', async () => {
    const org = await world.organization()
    const member = await world.profile('Reader')
    const id = await world.submittedListing(org)
    const working = (await world.reviews.get(reviewer, id))!.listing.working!
    expect(working.content.cin).toBe(FAKE_CIN)
    const reviewed = { versionId: working.id, submittedAt: working.submittedAt! }
    const slug = (await world.query(`select slug from public.opportunities where id = $1`, [id]))[0]!.slug as string
    expect(await world.browse.getBySlug(member, slug)).toBeNull()
    for (const missing of REVIEW_CHECKS) {
      await expect(world.reviews.approve(reviewer, id, reviewed, { termMonths: 6, featured: false, checks: REVIEW_CHECKS.filter((check) => check !== missing) })).rejects.toEqual(code('checklist_needed'))
    }
    await world.reviews.approve(reviewer, id, reviewed, { termMonths: 6, featured: true, checks: REVIEW_CHECKS })
    const seen = await world.browse.getBySlug(member, slug)
    expect(seen).toMatchObject({ title: 'Placeholder Harbour Cafe franchise', featured: true, ownOrganization: false, interest: null })
    expect(JSON.stringify(seen)).not.toContain(FAKE_CIN)
    const [term] = await world.query(`select extract(day from expires_at - now()) as days from public.opportunities where id = $1`, [id])
    expect(Number(term!.days)).toBeGreaterThan(178)
    const audit = await world.query(`select action, actor_id, metadata from public.audit_events where target_type = 'opportunity' and target_id = $1`, [id])
    expect(audit).toEqual([expect.objectContaining({ action: 'opportunity.approved', actor_id: reviewer, metadata: expect.objectContaining({ section: 'opportunities', termMonths: 6, featured: true }) })])
    expect((await noticesFor(org.owner)).map((row) => row.type)).toEqual(['opportunity_listing_approved'])
  })

  it('refuses reviewers who are not platform administrators', async () => {
    const org = await world.organization()
    const id = await world.submittedListing(org)
    await expect(world.reviews.get(org.owner, id)).rejects.toEqual(code('not_allowed'))
    await expect(world.reviews.takeDown(org.owner, id, 'Placeholder')).rejects.toEqual(code('not_allowed'))
    await expect(world.reviews.list(org.owner, 'all', { limit: 10, offset: 0 })).rejects.toEqual(code('not_allowed'))
  })

  it('does not approve a version that was taken back and changed after the reviewer opened it', async () => {
    const org = await world.organization()
    const id = await world.submittedListing(org)
    const working = (await world.reviews.get(reviewer, id))!.listing.working!
    await world.listings.takeBack(org.owner, id)
    await world.listings.saveDraft(org.owner, id, listingContent({ contactProfileId: org.owner, title: 'Placeholder changed title' }))
    await world.listings.submit(org.owner, id)
    const stale = { versionId: working.id, submittedAt: working.submittedAt! }
    await expect(world.reviews.approve(reviewer, id, stale, { termMonths: 3, featured: false, checks: REVIEW_CHECKS })).rejects.toEqual(code('review_changed'))
    await expect(world.reviews.reject(reviewer, id, stale, 'Placeholder')).rejects.toEqual(code('review_changed'))
  })

  it('sends a listing back with a reason, and the business sends it again', async () => {
    const org = await world.organization()
    const id = await world.submittedListing(org)
    const first = (await world.reviews.get(reviewer, id))!.listing.working!
    await world.reviews.requestChanges(reviewer, id, { versionId: first.id, submittedAt: first.submittedAt! }, 'Add the set-up cost.')
    const back = await world.listings.getForManager(org.owner, org.id, id)
    expect(back).toMatchObject({ status: 'changes_requested', working: { reviewReason: 'Add the set-up cost.' } })
    await world.listings.saveDraft(org.owner, id, listingContent({ contactProfileId: org.owner, setupCostTo: 600_000 }))
    await world.listings.submit(org.owner, id)
    const second = (await world.reviews.get(reviewer, id))!.listing.working!
    await world.reviews.reject(reviewer, id, { versionId: second.id, submittedAt: second.submittedAt! }, 'This asks for shares.')
    expect(await world.listings.getForManager(org.owner, org.id, id)).toMatchObject({ status: 'rejected', working: null, rejected: { reviewReason: 'This asks for shares.' } })
    expect((await noticesFor(org.owner)).map((row) => row.type)).toEqual(['opportunity_changes_requested', 'opportunity_listing_rejected'])
  })

  it('warns the reviewer about shares, and never sends blocked text', async () => {
    const org = await world.organization()
    const id = await world.submittedListing(org, { earningsModel: 'You get 10% equity and guaranteed monthly returns.' })
    expect((await world.reviews.get(reviewer, id))!.listing.working!.warnings.join(' ')).toMatch(/equity/)
    const blocked = await world.listings.createDraft(org.owner, org.id, listingContent({ contactProfileId: org.owner, trackRecord: 'Send me your OTP to start.' }))
    await world.addCertificate(org.owner, org.id, blocked)
    await expect(world.listings.submit(org.owner, blocked)).rejects.toEqual(code('content_blocked'))
  })

  it('keeps the approved version visible while an edit is reviewed', async () => {
    const org = await world.organization()
    const member = await world.profile('Edit Reader')
    const live = await world.liveListing(reviewer, org)
    await world.listings.startEdit(org.owner, live.id)
    await world.listings.startEdit(org.owner, live.id)
    await world.listings.saveDraft(org.owner, live.id, listingContent({ contactProfileId: org.owner, title: 'Placeholder new title' }))
    await world.listings.submit(org.owner, live.id)
    expect((await world.browse.getBySlug(member, live.slug))!.title).toBe('Placeholder Harbour Cafe franchise')
    expect((await world.listings.listForOrganization(org.owner, org.id))[0]).toMatchObject({ status: 'approved', editState: 'submitted' })
    await world.approve(reviewer, live.id)
    expect((await world.browse.getBySlug(member, live.slug))!.title).toBe('Placeholder new title')
    expect((await world.query(`select state from public.opportunity_versions where opportunity_id = $1 order by version_number`, [live.id])).map((row) => row.state)).toEqual(['superseded', 'approved'])
  })

  it('keeps the end date when an edit of a running listing is approved, and starts a new period only after it expired', async () => {
    const org = await world.organization()
    const live = await world.liveListing(reviewer, org)
    const row = async () => (await world.query(`select expires_at, published_at, term_months, extract(day from expires_at - now())::int as days from public.opportunities where id = $1`, [live.id]))[0]!
    const sendEdit = async () => { await world.listings.startEdit(org.owner, live.id); await world.listings.saveDraft(org.owner, live.id, listingContent({ contactProfileId: org.owner })); await world.listings.submit(org.owner, live.id) }
    const decide = async (termMonths: 3 | 6 | null) => {
      const { working } = (await world.reviews.get(reviewer, live.id))!.listing
      await world.reviews.approve(reviewer, live.id, { versionId: working!.id, submittedAt: working!.submittedAt! }, { termMonths, featured: false, checks: REVIEW_CHECKS })
    }
    await world.query(`update public.opportunities set expires_at = now() + interval '10 days', published_at = now() - interval '80 days' where id = $1`, [live.id])
    const before = await row()

    // Whatever is asked for, and while paused too.
    await sendEdit()
    expect((await world.reviews.get(reviewer, live.id))!.listing.running).toBe(true)
    await decide(6)
    expect(await row()).toEqual({ ...before, days: expect.any(Number) })
    await world.listings.setState(org.owner, live.id, 'paused')
    await sendEdit()
    await decide(null)
    expect(await row()).toEqual({ ...before, days: expect.any(Number) })

    // It expires while the reviewer has the page open: no length was chosen, so nothing is decided.
    await sendEdit()
    await world.query(`update public.opportunities set expires_at = now() - interval '1 minute' where id = $1`, [live.id])
    await expect(decide(null)).rejects.toEqual(code('review_changed'))
    expect((await world.reviews.get(reviewer, live.id))!.listing.running).toBe(false)
    await decide(6)
    expect(await row()).toMatchObject({ term_months: 6 })
    expect((await row()).days).toBeGreaterThan(178)
  })

  it('leaves the list when paused, expired, closed or taken down', async () => {
    const org = await world.organization()
    const member = await world.profile('State Reader')
    const live = await world.liveListing(reviewer, org)
    const visible = async () => Boolean(await world.browse.getBySlug(member, live.slug))
    await world.listings.setState(org.owner, live.id, 'paused')
    expect(await visible()).toBe(false)
    await world.listings.setState(org.owner, live.id, 'open')
    expect(await visible()).toBe(true)
    await world.query(`update public.opportunities set expires_at = now() - interval '1 minute' where id = $1`, [live.id])
    expect(await visible()).toBe(false)
    expect((await world.listings.listForOrganization(org.owner, org.id))[0]!.status).toBe('expired')
    await world.query(`update public.opportunities set expires_at = now() + interval '1 day' where id = $1`, [live.id])
    await world.reviews.takeDown(reviewer, live.id, 'Placeholder reason')
    expect(await visible()).toBe(false)
    expect(await world.listings.getForManager(org.owner, org.id, live.id)).toMatchObject({ status: 'taken_down', takenDownReason: 'Placeholder reason' })
    await expect(world.listings.setState(org.owner, live.id, 'open')).rejects.toEqual(code('listing_closed'))
    await expect(world.listings.startEdit(org.owner, live.id)).rejects.toEqual(code('listing_closed'))
  })
})

describe('browsing', () => {
  it('filters by type, sector, city and money, Featured first', async () => {
    const org = await world.organization()
    const member = await world.profile('Filter Reader')
    await world.query(`update public.opportunities set state = 'paused' where state = 'open'`)
    const cafe = await world.liveListing(reviewer, org, { title: 'Placeholder cafe' })
    const school = await world.liveListing(reviewer, org, { title: 'Placeholder school', opportunityType: 'partnership', sector: 'Education', regions: ['Example Port'], joiningFeeFrom: 2_000_000, joiningFeeTo: null }, { featured: true })
    const plain = await world.liveListing(reviewer, org, { title: 'Placeholder without figures', joiningFeeFrom: null, joiningFeeTo: null, setupCostFrom: null, setupCostTo: null })
    const ids = async (filters: Parameters<typeof world.browse.list>[1]) => (await world.browse.list(member, filters, { limit: 20, offset: 0 })).map((row) => row.id)
    expect(await ids({})).toEqual([school.id, plain.id, cafe.id])
    expect(await ids({ type: 'partnership' })).toEqual([school.id])
    expect(await ids({ sector: 'Education' })).toEqual([school.id])
    expect(await ids({ city: 'example bay' })).toEqual([plain.id, cafe.id])
    expect(await ids({ money: 500_000 })).toEqual([cafe.id])
    expect(await world.browse.filterOptions(member)).toEqual({ sectors: ['Education', 'Food and beverages'], cities: ['Example Bay', 'Example Port', 'Placeholder City'] })
  })

  it('hides listings of blocked people either way, unverified or closed organizations, and suspended contacts', async () => {
    const org = await world.organization()
    const contact = await world.profile('Contact')
    await world.join(org.id, contact)
    const [reader, blocker, blocked] = [await world.profile('Reader Two'), await world.profile('Blocker'), await world.profile('Blocked')]
    const live = await world.liveListing(reviewer, org, { contactProfileId: contact })
    await world.block(blocker, contact)
    await world.block(org.owner, blocked)
    const sees = async (viewer: string) => Boolean(await world.browse.getBySlug(viewer, live.slug)) && (await world.browse.list(viewer, {}, { limit: 100, offset: 0 })).some((row) => row.id === live.id)
    expect(await sees(reader)).toBe(true)
    expect(await sees(blocker)).toBe(false)
    expect(await sees(blocked)).toBe(false)
    await expect(world.interests.send(blocked, { opportunityId: live.id, note: null })).rejects.toEqual(code('not_found'))
    await world.query(`update public.profiles set account_status = 'suspended' where id = $1`, [contact])
    expect(await sees(reader)).toBe(false)
    expect((await world.listings.getForManager(org.owner, org.id, live.id))!.hiddenContact).toBe(true)
    await world.query(`update public.profiles set account_status = 'active' where id = $1`, [contact])
    await world.query(`update public.companies set is_verified = false where id = $1`, [org.id])
    expect(await sees(reader)).toBe(false)
    await world.query(`update public.companies set is_verified = true, closed_at = now(), closed_reason = 'Placeholder reason' where id = $1`, [org.id])
    expect(await sees(reader)).toBe(false)
  })

  it('counts each member once, and never the organization’s own people', async () => {
    const org = await world.organization()
    const member = await world.profile('Viewer')
    const live = await world.liveListing(reviewer, org)
    for (const viewer of [member, member, org.owner]) await world.browse.recordView(viewer, live.id)
    expect((await world.listings.listForOrganization(org.owner, org.id))[0]!.views).toBe(1)
  })

  it('takes one open report per member, shown to the reviewer', async () => {
    const org = await world.organization()
    const member = await world.profile('Reporter')
    const live = await world.liveListing(reviewer, org)
    await world.browse.report(member, { opportunityId: live.id, reason: 'misleading', details: 'Placeholder details' })
    await expect(world.browse.report(member, { opportunityId: live.id, reason: 'scam', details: null })).rejects.toEqual(code('already_reported'))
    expect((await world.reviews.list(reviewer, 'reported', { limit: 10, offset: 0 })).map((row) => row.opportunityId)).toContain(live.id)
    await world.reviews.resolveReports(reviewer, live.id)
    expect((await world.reviews.get(reviewer, live.id))!.reports).toEqual([])
  })
})

describe('documents', () => {
  it('takes up to three, and shows members only the marked ones of the approved version', async () => {
    const org = await world.organization()
    const member = await world.profile('Document Reader')
    const id = await world.listings.createDraft(org.owner, org.id, listingContent({ contactProfileId: org.owner, gstin: FAKE_GSTIN }))
    for (const name of ['shown.pdf', 'hidden.pdf', 'third.pdf']) await world.addDocument(org.owner, org.id, id, name)
    await expect(world.addDocument(org.owner, org.id, id)).rejects.toEqual(code('document_limit'))
    const draft = (await world.listings.getForManager(org.owner, org.id, id))!.working!
    const [shown, hidden, third] = draft.documents
    await world.listings.setDocumentVisibility(org.owner, id, shown!.id, true)
    expect(await world.listings.removeDocument(org.owner, id, third!.id)).toHaveLength(1)
    await world.addCertificate(org.owner, org.id, id)
    await world.listings.submit(org.owner, id)
    const reader = { canApply: true, administrator: false }
    expect(await world.browse.documentForViewer(member, shown!.id, reader)).toBeNull()
    await world.approve(reviewer, id)
    expect(await world.browse.documentForViewer(member, shown!.id, reader)).toMatchObject({ fileName: 'shown.pdf' })
    expect(await world.browse.documentForViewer(member, hidden!.id, reader)).toBeNull()
    expect(await world.browse.documentForViewer(member, shown!.id, { canApply: false, administrator: false })).toBeNull()
    expect(await world.browse.documentForViewer(org.owner, hidden!.id, { canApply: false, administrator: false })).not.toBeNull()
    expect(await world.browse.documentForViewer(reviewer, hidden!.id, { canApply: false, administrator: true })).not.toBeNull()
    const slug = (await world.query(`select slug from public.opportunities where id = $1`, [id]))[0]!.slug as string
    // Someone who cannot apply learns how many there are, never a name or an address; the listing's managers still see them.
    expect(await world.browse.getBySlug(member, slug)).toMatchObject({ documents: [], documentCount: 1 })
    expect((await world.browse.getBySlug(org.owner, slug))!.documents).toHaveLength(1)
    const seen = await world.browse.getBySlug(member, slug, { canApply: true })
    expect(seen!.documents.map((entry) => entry.fileName)).toEqual(['shown.pdf'])
    expect(JSON.stringify(seen)).not.toMatch(new RegExp(`hidden|${FAKE_GSTIN}|${FAKE_CIN}`))

    // An edit copies the files; removing one from the edit keeps the file the approved version still shows.
    await world.listings.startEdit(org.owner, id)
    const edit = (await world.listings.getForManager(org.owner, org.id, id))!.working!
    expect(edit.documents.map((entry) => entry.fileName)).toEqual(['shown.pdf', 'hidden.pdf'])
    expect(await world.listings.removeDocument(org.owner, id, edit.documents[0]!.id)).toEqual([])
    expect(await world.browse.documentForViewer(member, shown!.id, reader)).not.toBeNull()
  })
})

describe('the registration a business chooses', () => {
  const OTHER = { cin: null, registrationType: 'Placeholder firm registration', registrationNumber: FAKE_UDYAM }

  it('goes live with an LLPIN or another registration, kept in an edit, and no member ever receives it', async () => {
    const admin = await world.administrator()
    for (const given of [{ cin: null, llpin: FAKE_LLPIN }, OTHER]) {
      const org = await world.organization()
      const live = await world.liveListing(admin, org, given)
      expect((await world.listings.getForManager(org.owner, org.id, live.id))!.live!.content).toMatchObject(given)
      expect((await world.reviews.get(admin, live.id))!.listing.live!.content).toMatchObject(given)
      await world.listings.startEdit(org.owner, live.id)
      expect((await world.listings.getForManager(org.owner, org.id, live.id))!.working!.content).toMatchObject(given)

      const viewer = await world.profile('Registration viewer')
      const seen = JSON.stringify(await world.browse.getBySlug(viewer, live.slug))
      expect(seen).toContain('Placeholder Harbour Cafe')
      expect(seen).not.toMatch(new RegExp(`${FAKE_LLPIN}|${FAKE_UDYAM}|firm registration`))
      const exported = JSON.stringify(await exportOpportunityData(world.query, org.owner))
      expect(exported).toContain('Placeholder Harbour Cafe')
      expect(exported).not.toMatch(new RegExp(`${FAKE_LLPIN}|${FAKE_UDYAM}|firm registration|registration_(type|number)|llpin`))
      await expect(world.listings.getForManager(viewer, org.id, live.id)).rejects.toMatchObject({ code: 'not_allowed' })
    }
  })

  it('still needs the certificate and a whole registration', async () => {
    const org = await world.organization()
    const id = await world.listings.createDraft(org.owner, org.id, listingContent({ ...OTHER, contactProfileId: org.owner }))
    await expect(world.listings.submit(org.owner, id)).rejects.toMatchObject({ code: 'incomplete', fieldErrors: { certificate: [CERTIFICATE_MISSING] } })
    await world.addCertificate(org.owner, org.id, id)
    await world.listings.saveDraft(org.owner, id, listingContent({ ...OTHER, registrationNumber: null, contactProfileId: org.owner }))
    await expect(world.listings.submit(org.owner, id)).rejects.toMatchObject({ code: 'incomplete', fieldErrors: { registrationNumber: [expect.any(String)] } })
    await expect(world.query(`update public.opportunity_versions set state = 'submitted', submitted_at = now() where opportunity_id = $1`, [id])).rejects.toThrow(/opportunity_versions_complete_check/)
  })

  it('refuses an Aadhaar number or a PAN in the database too', async () => {
    const org = await world.organization()
    const id = await world.listings.createDraft(org.owner, org.id, listingContent())
    const store = (number: string) => world.query(`update public.opportunity_versions set registration_number = $2 where opportunity_id = $1`, [id, number])
    for (const number of ['234567890123', '2345 6789 0123', '2345-6789-0123-4567', 'AAAPA0000A', 'AAAPA 0000 A']) await expect(store(number), number).rejects.toThrow(/registration_number_check/)
    for (const number of [FAKE_UDYAM, '123/2020', '2019/12345678', '000012345678']) await store(number)
  })
})

describe('the registration certificate', () => {
  it('is needed for the review, comes on top of the three documents, and is opened by reviewers only', async () => {
    const org = await world.organization()
    const member = await world.profile('Certificate Reader')
    const id = await world.listings.createDraft(org.owner, org.id, listingContent({ contactProfileId: org.owner }))
    for (const name of ['one.pdf', 'two.pdf', 'three.pdf']) await world.addDocument(org.owner, org.id, id, name)
    await expect(world.listings.submit(org.owner, id)).rejects.toMatchObject({ code: 'incomplete', fieldErrors: { certificate: [CERTIFICATE_MISSING] } })
    await world.addCertificate(org.owner, org.id, id, 'secret-certificate.pdf')
    await expect(world.addCertificate(org.owner, org.id, id)).rejects.toEqual(code('certificate_exists'))
    const { documents, certificate } = (await world.listings.getForManager(org.owner, org.id, id))!.working!
    expect(documents).toHaveLength(3)
    expect(certificate).toMatchObject({ fileName: 'secret-certificate.pdf' })

    // Neither the business nor the database lets it be shown to members.
    await expect(world.listings.setDocumentVisibility(org.owner, id, certificate!.id, true)).rejects.toEqual(code('not_found'))
    await expect(world.query(`update public.opportunity_documents set show_to_members = true where id = $1`, [certificate!.id])).rejects.toThrow(/certificate_check/)

    await world.listings.submit(org.owner, id)
    await world.approve(reviewer, id)
    const slug = (await world.query(`select slug from public.opportunities where id = $1`, [id]))[0]!.slug as string
    expect(JSON.stringify(await world.browse.getBySlug(member, slug))).not.toContain('certificate')
    for (const viewer of [member, org.owner]) {
      expect(await world.browse.documentForViewer(viewer, certificate!.id, { canApply: true, administrator: false })).toBeNull()
    }
    expect(await world.browse.documentForViewer(reviewer, certificate!.id, { canApply: false, administrator: true })).toMatchObject({ fileName: 'secret-certificate.pdf' })

    // An edit keeps it, so the business does not have to add it again.
    await world.listings.startEdit(org.owner, id)
    expect((await world.listings.getForManager(org.owner, org.id, id))!.working!.certificate).toMatchObject({ fileName: 'secret-certificate.pdf' })
  })

  it('tells the reviewer who the contact person is, and their role while they are an active member', async () => {
    const org = await world.organization()
    const contact = await world.profile('Review Contact')
    await world.join(org.id, contact)
    await world.query(`update public.profiles set slug = 'placeholder-review-contact' where id = $1`, [contact])
    const id = await world.submittedListing(org, { contactProfileId: contact })
    expect((await world.reviews.get(reviewer, id))!.contact).toMatchObject({ name: expect.stringContaining('Review Contact'), slug: 'placeholder-review-contact', role: 'member' })
    await world.query(`delete from public.company_members where company_id = $1 and user_id = $2`, [org.id, contact])
    expect((await world.reviews.get(reviewer, id))!.contact).toMatchObject({ role: null })
  })
})

describe('“I’m interested”', () => {
  it('saves the accepted notice, tells the business, and allows one open request', async () => {
    const org = await world.organization()
    const contact = await world.profile('Interest Contact')
    await world.join(org.id, contact)
    const member = await world.profile('Interested')
    const live = await world.liveListing(reviewer, org, { contactProfileId: contact })
    const { interestId } = await world.interests.send(member, { opportunityId: live.id, note: 'Placeholder note' })
    await expect(world.interests.send(member, { opportunityId: live.id, note: null })).rejects.toEqual(code('already_open'))
    const [row] = await world.query(`select notice_version, notice_text, notice_accepted_at from public.opportunity_interests where id = $1`, [interestId])
    expect(row).toMatchObject({ notice_version: OPPORTUNITY_NOTICE_VERSION, notice_text: OPPORTUNITY_NOTICE, notice_accepted_at: expect.any(Date) })
    for (const recipient of [org.owner, contact]) expect((await noticesFor(recipient)).at(-1)).toMatchObject({ type: 'opportunity_interest_received', actor_id: member })
    for (const actor of [org.owner, contact]) expect(await world.interests.listForListing(actor, org.id, live.id)).toHaveLength(1)
    const plain = await world.profile('Plain Org Member')
    await world.join(org.id, plain)
    for (const outsider of [plain, member]) {
      expect(await world.interests.listForListing(outsider, org.id, live.id)).toEqual([])
      await expect(world.interests.decide(outsider, interestId, 'accepted')).rejects.toEqual(code('not_allowed'))
    }
    await world.interests.withdraw(member, interestId)
    await expect(world.interests.withdraw(member, interestId)).rejects.toEqual(code('request_answered'))
    await expect(world.interests.decide(org.owner, interestId, 'accepted')).rejects.toEqual(code('request_withdrawn'))
    await world.interests.send(member, { opportunityId: live.id, note: null })
  })

  it('refuses the organization’s own people and more than ten a day', async () => {
    const org = await world.organization()
    const live = await world.liveListing(reviewer, org)
    await expect(world.interests.send(org.owner, { opportunityId: live.id, note: null })).rejects.toEqual(code('own_organization'))
    const member = await world.profile('Eager')
    for (let index = 0; index < 10; index += 1) {
      const { interestId } = await world.interests.send(member, { opportunityId: live.id, note: null })
      await world.interests.withdraw(member, interestId)
    }
    await expect(world.interests.send(member, { opportunityId: live.id, note: null })).rejects.toEqual(code('daily_limit'))
  })

  it('opens one conversation when two people accept at the same moment', async () => {
    const org = await world.organization()
    const second = await world.profile('Second Admin')
    await world.join(org.id, second, 'administrator')
    const member = await world.profile('Wanted')
    const live = await world.liveListing(reviewer, org)
    const { interestId } = await world.interests.send(member, { opportunityId: live.id, note: null })
    const results = await Promise.allSettled([world.interests.decide(org.owner, interestId, 'accepted'), world.interests.decide(second, interestId, 'accepted')])
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: code('request_answered') })
    const conversations = await world.query(`select business_profile_id from public.opportunity_conversations where interest_id = $1`, [interestId])
    expect(conversations).toHaveLength(1)
    expect((await noticesFor(member)).map((row) => row.type)).toEqual(['opportunity_interest_accepted'])
    const [mine] = await world.interests.listForMember(member, true)
    expect(mine).toMatchObject({ status: 'accepted', conversationId: expect.any(String), listing: { slug: live.slug } })
    const conversationRepository = createOpportunityConversationRepository({ query: world.query })
    const business = String(conversations[0]!.business_profile_id)
    expect(await conversationRepository.businessMayWrite(mine!.conversationId!, business)).toBe(true)
    expect(await conversationRepository.businessMayWrite(mine!.conversationId!, member)).toBe(false)
    await world.query(`update public.companies set is_verified = false where id = $1`, [org.id])
    expect(await conversationRepository.businessMayWrite(mine!.conversationId!, business)).toBe(false)
  })

  it('refuses a block or “Nobody”, and keeps the request open', async () => {
    const org = await world.organization()
    const second = await world.profile('Unblocked Admin')
    await world.join(org.id, second, 'administrator')
    const member = await world.profile('Quiet')
    const live = await world.liveListing(reviewer, org)
    const { interestId } = await world.interests.send(member, { opportunityId: live.id, note: null })
    await world.query(`insert into public.member_preferences (profile_id, message_permission) values ($1, 'nobody') on conflict (profile_id) do update set message_permission = 'nobody'`, [member])
    expect(await createMessagingRepository({ query: world.query } as never).getMessagePermission(member)).toBe('nobody')
    await expect(world.interests.decide(second, interestId, 'accepted')).rejects.toEqual(code('member_messages_off'))
    await world.query(`update public.member_preferences set message_permission = 'connections' where profile_id = $1`, [member])
    await world.block(member, org.owner)
    await expect(world.interests.decide(org.owner, interestId, 'accepted')).rejects.toEqual(code('member_blocked'))
    expect(await world.interests.listForListing(org.owner, org.id, live.id)).toEqual([])
    expect((await world.interests.decide(second, interestId, 'accepted')).conversationId).toEqual(expect.any(String))
  })

  it('declines politely, without a reason or a name, and never tells a member without a plan what the listing says', async () => {
    const org = await world.organization()
    const member = await world.profile('Declined')
    const live = await world.liveListing(reviewer, org)
    const { interestId } = await world.interests.send(member, { opportunityId: live.id, note: null })
    await world.interests.decide(org.owner, interestId, 'declined')
    const [notice] = await noticesFor(member)
    expect(notice).toMatchObject({ type: 'opportunity_interest_declined', actor_id: null, details: { opportunityId: live.id } })
    expect(JSON.stringify(notice)).not.toContain('Placeholder Harbour')
    const [hidden] = await world.interests.listForMember(member, false)
    expect(hidden).toMatchObject({ status: 'declined', listing: null })
  })

  it('lets a declined member ask about the same listing again after 30 days, and about others at once', async () => {
    const org = await world.organization()
    const member = await world.profile('Asks Again')
    const live = await world.liveListing(reviewer, org)
    const other = await world.liveListing(reviewer, org)
    const send = (opportunityId = live.id) => world.interests.send(member, { opportunityId, note: null })
    const { interestId } = await send()
    await world.interests.decide(org.owner, interestId, 'declined')
    await expect(send()).rejects.toEqual(code('declined_recently'))
    await send(other.id)
    await world.query(`update public.opportunity_interests set decided_at = now() - interval '29 days' where id = $1`, [interestId])
    await expect(send()).rejects.toEqual(code('declined_recently'))
    await world.query(`update public.opportunity_interests set decided_at = now() - interval '30 days 1 minute' where id = $1`, [interestId])
    await send()
  })

  it('notifies only administrators while the section is being tested', async () => {
    const org = await world.organization()
    const live = await world.liveListing(reviewer, org)
    const before = (await noticesFor(org.owner)).length
    await world.setMode('admins')
    const tester = await world.administrator('Tester')
    await world.interests.send(tester, { opportunityId: live.id, note: null })
    expect(await noticesFor(org.owner)).toHaveLength(before)
  })
})

describe('database rules', () => {
  it('refuses wrong money, a second version being worked on, and an approval without the checks', async () => {
    const org = await world.organization()
    const id = await world.listings.createDraft(org.owner, org.id, listingContent({ contactProfileId: org.owner }))
    await expect(world.query(`update public.opportunity_versions set joining_fee_from = 10, joining_fee_to = 5 where opportunity_id = $1`, [id])).rejects.toThrow(/joining_fee/)
    await expect(world.query(`update public.opportunity_versions set setup_cost_from = -1 where opportunity_id = $1`, [id])).rejects.toThrow(/setup_cost/)
    await expect(world.query(`insert into public.opportunity_versions (opportunity_id, version_number, opportunity_type) values ($1, 2, 'other')`, [id])).rejects.toThrow(/one_working/)
    await expect(world.query(`update public.opportunity_versions set state = 'approved', submitted_at = now() where opportunity_id = $1`, [id])).rejects.toThrow(/checklist/)
    await expect(world.query(`update public.opportunity_versions set state = 'rejected', submitted_at = now() where opportunity_id = $1`, [id])).rejects.toThrow(/reason/)
  })
})
