// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

const storage = vi.hoisted(() => ({
  createMediaUploadUrl: vi.fn(async (input: { key: string }) => `https://storage.example.com/upload/${input.key}`),
  createMediaDownloadUrl: vi.fn(async (input: { key: string }) => `https://storage.example.com/read/${input.key}`),
  createMediaReadUrl: vi.fn(async (key: string) => `https://storage.example.com/image/${key}`),
  headMediaObject: vi.fn(async () => ({ contentType: 'application/pdf', contentLength: 1000 })),
  readMediaObjectPrefix: vi.fn(async () => new TextEncoder().encode('%PDF-1.7')),
  deleteMediaObject: vi.fn(async () => undefined),
}))
vi.mock('@/lib/aws/storage', () => storage)
vi.mock('@/lib/db/client', async () => (await import('./test-app')).databaseModule)
vi.mock('@/features/auth/aws-queries', async () => (await import('./test-app')).authModule)
vi.mock('@/features/auth/queries', async () => (await import('./test-app')).authModule)
vi.mock('@/features/admin/mfa-gate', async () => (await import('./test-app')).mfaModule)
vi.mock('next/navigation', async () => (await import('./test-app')).navigationModule)
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

import OrganizationOpportunitiesPage from '@/app/(app)/organizations/[slug]/opportunities/page'
import NewListingPage from '@/app/(app)/organizations/[slug]/opportunities/new/page'
import ListingPage from '@/app/(app)/organizations/[slug]/opportunities/[opportunityId]/page'
import { GET as openDocument } from '@/app/api/opportunities/documents/[documentId]/route'
import {
  addListingDocumentAction, answerInterestAction, changeListingAction, createListingAction, discardListingDraftAction,
  prepareListingDocumentAction, removeListingDocumentAction, saveListingAction, showListingDocumentAction,
} from './listing-actions'
import { testApp } from './test-app'
import { FAKE_CIN, FAKE_UDYAM, opportunitiesWorld } from './test-fixtures'
import { pageHtml } from './test-render'
import { CERTIFICATE_MISSING, REGISTRATION_ERRORS, ERROR_COPY, HELP_COPY } from './wording'

let db: TestDatabase
let world: ReturnType<typeof opportunitiesWorld>
let org: Awaited<ReturnType<ReturnType<typeof opportunitiesWorld>['organization']>>
let admin: string
let ordinary: string
let contact: string
let outsider: string
let paid: string
let suspended: string
let live: { id: string; slug: string }
let interestId: string

beforeAll(async () => {
  db = await createTestDatabase()
  testApp.use(db)
  world = opportunitiesWorld(db)
  admin = await world.administrator()
  org = await world.organization()
  ordinary = await world.profile('Ordinary')
  contact = await world.profile('Contact')
  outsider = await world.profile('Outsider')
  paid = await world.profile('Paid')
  await world.join(org.id, ordinary)
  await world.join(org.id, contact)
  suspended = await world.profile('Suspended', 'suspended')
  await world.join(org.id, suspended, 'administrator')
  live = await world.liveListing(admin, org, { contactProfileId: contact, title: 'Placeholder live listing' })
  interestId = (await world.interests.send(paid, { opportunityId: live.id, note: 'Made-up note' })).interestId
}, 120_000)
afterAll(async () => { await db.close() })
beforeEach(async () => {
  vi.clearAllMocks()
  await world.setMode('on')
})

const params = <T extends object>(value: T) => ({ params: Promise.resolve({ slug: org.slug, ...value }) })
const listPage = () => pageHtml(() => OrganizationOpportunitiesPage(params({})))
const newPage = () => pageHtml(() => NewListingPage(params({})))
const listingPage = (opportunityId = live.id) => pageHtml(() => ListingPage(params({ opportunityId })))
const open = (documentId: string) => openDocument(new Request('https://example.com'), { params: Promise.resolve({ documentId }) })

function form(entries: Record<string, string>) {
  const data = new FormData()
  for (const [key, value] of Object.entries(entries)) data.append(key, value)
  return data
}
const listingForm = (extra: Record<string, string> = {}) => form({
  opportunityType: 'partnership', title: 'Placeholder new listing', summary: 'A made-up summary.', sector: 'Other', regions: 'Example Bay',
  contactProfileId: contact, trackRecord: 'Made-up record.', partnerGets: 'Training.', joiningFeeFrom: '1,00,000', joiningFeeTo: '2,00,000',
  setupCostFrom: '', setupCostTo: '', yearlyCostFrom: '', yearlyCostTo: '', moneyNote: '', earningsModel: 'Sales.', launchSteps: 'Call', cin: FAKE_CIN, gstin: '',
  notAnOfferConfirmed: 'on', ...extra,
})
const allActions = () => Promise.all([
  createListingAction({ companyId: org.id, slug: org.slug }, { status: 'idle' }, listingForm()).then((state) => state.status === 'done' ? state.result : null),
  saveListingAction(live.id, { status: 'idle' }, listingForm()).then((state) => state.status === 'done' ? state.result : null),
  changeListingAction(live.id, 'pause'),
  discardListingDraftAction(live.id, org.slug),
  prepareListingDocumentAction(live.id, { fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 1000 }),
  addListingDocumentAction(live.id, { fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 1000, storagePath: `opportunity-documents/${org.id}/${live.id}/${crypto.randomUUID()}.pdf` }),
  showListingDocumentAction(live.id, crypto.randomUUID(), true),
  removeListingDocumentAction(live.id, crypto.randomUUID()),
])

describe('the organization’s side, for every kind of viewer', () => {
  it('shows the owner the list, the form and the listing', async () => {
    testApp.signIn(org.owner)
    expect(await listPage()).toContain('Placeholder live listing')
    expect(await newPage()).toContain('Save draft and continue')
    const html = await listingPage()
    expect(html).toContain('Make changes')
    expect(html).toContain('Made-up note')
    expect(html).toContain(FAKE_CIN)
  })

  it('answers not found and refuses every action while the section is off', async () => {
    await world.setMode('off')
    for (const viewer of [org.owner, admin, contact, outsider]) {
      testApp.signIn(viewer)
      for (const page of [listPage, newPage, listingPage]) expect(await page()).toBe('[NOT_FOUND]')
      for (const result of await allActions()) expect(result).toMatchObject({ ok: false, code: 'unavailable' })
      expect(await answerInterestAction(interestId, 'accepted')).toMatchObject({ ok: false, code: 'unavailable' })
    }
  })

  it('opens for platform administrators only in "admins": an owner who is not one gets not found', async () => {
    await world.setMode('admins')
    testApp.signIn(org.owner)
    expect(await listPage()).toBe('[NOT_FOUND]')
    for (const result of await allActions()) expect(result).toMatchObject({ ok: false, code: 'unavailable' })
    // Being an administrator of Sea N Shore gives no right over another organization's manage area.
    testApp.signIn(admin)
    expect(await listPage()).toBe('[NOT_FOUND]')
    expect(await changeListingAction(live.id, 'pause')).toMatchObject({ ok: false })
    const tester = await world.administrator('Tester')
    await world.join(org.id, tester, 'administrator')
    testApp.signIn(tester)
    expect(await listPage()).toContain('Placeholder live listing')
  })

  it.each(['ordinary', 'outsider', 'paid'] as const)('gives %s members nothing', async (kind) => {
    testApp.signIn({ ordinary, outsider, paid }[kind])
    for (const page of [listPage, newPage, listingPage]) expect(await page()).toBe('[NOT_FOUND]')
    for (const result of await allActions()) expect(result).toMatchObject({ ok: false })
    expect(await answerInterestAction(interestId, 'accepted')).toMatchObject({ ok: false, code: 'not_allowed' })
  })

  it('treats suspended accounts and visitors as signed out', async () => {
    for (const viewer of [suspended, null]) {
      testApp.signIn(viewer)
      expect(await listPage()).toBe('[Authentication required.]')
      for (const result of await allActions()) expect(result).toMatchObject({ ok: false, code: 'signed_out' })
      expect(await answerInterestAction(interestId, 'accepted')).toMatchObject({ ok: false, code: 'signed_out' })
    }
  })

  it('shows the contact person the interested members of their listing, and no registration number', async () => {
    testApp.signIn(contact)
    expect(await listPage()).toBe('[NOT_FOUND]')
    const html = await listingPage()
    expect(html).toContain('Placeholder Paid')
    expect(html).toContain('Accept')
    expect(html).not.toContain(FAKE_CIN)
    expect(html).not.toContain('Make changes')
  })

  it('does not open for an unverified or a closed organization', async () => {
    const unverified = await world.organization({ verified: false })
    testApp.signIn(unverified.owner)
    expect(await pageHtml(() => OrganizationOpportunitiesPage({ params: Promise.resolve({ slug: unverified.slug }) }))).toContain('has verified this organization')
    expect(await createListingAction({ companyId: unverified.id, slug: unverified.slug }, { status: 'idle' }, listingForm())).toMatchObject({ result: { ok: false, code: 'not_allowed' } })
    const closed = await world.organization()
    await world.query(`update public.companies set closed_at = now(), closed_reason = 'Placeholder reason' where id = $1`, [closed.id])
    testApp.signIn(closed.owner)
    expect(await pageHtml(() => OrganizationOpportunitiesPage({ params: Promise.resolve({ slug: closed.slug }) }))).toBe('[NOT_FOUND]')
  })
})

describe('writing a listing', () => {
  it('saves a draft, adds a checked document and sends it for review', async () => {
    testApp.signIn(org.owner)
    const error = await createListingAction({ companyId: org.id, slug: org.slug }, { status: 'idle' }, listingForm({ title: 'Placeholder second', cin: '' })).catch((caught: Error) => caught.message)
    const id = String(error).match(/opportunities\/([0-9a-f-]{36})$/)![1]!

    const prepared = await prepareListingDocumentAction(id, { fileName: 'plan.pdf', mimeType: 'application/pdf', sizeBytes: 1000 })
    if (!prepared.ok) throw new Error(prepared.error)
    expect(prepared.storagePath).toMatch(new RegExp(`^opportunity-documents/${org.id}/${id}/`))
    expect(await addListingDocumentAction(id, prepared)).toMatchObject({ ok: true })

    // The certificate has its own place, next to the documents, and is needed for the review.
    const early = await saveListingAction(id, { status: 'idle' }, listingForm({ title: 'Placeholder second', intent: 'submit' }))
    expect(early).toMatchObject({ result: { ok: false, code: 'incomplete', fieldErrors: { certificate: [CERTIFICATE_MISSING] } } })
    const certificate = await prepareListingDocumentAction(id, { kind: 'certificate', fileName: 'certificate.pdf', mimeType: 'application/pdf', sizeBytes: 1000 })
    if (!certificate.ok) throw new Error(certificate.error)
    expect(await addListingDocumentAction(id, { ...certificate, kind: 'certificate' })).toMatchObject({ ok: true, message: expect.stringContaining('Only Sea N Shore’s reviewers') })
    expect(await prepareListingDocumentAction(id, { kind: 'certificate', fileName: 'again.pdf', mimeType: 'application/pdf', sizeBytes: 1000 })).toMatchObject({ ok: false, code: 'certificate_exists' })
    const [stored] = await world.query(`select d.id from public.opportunity_documents d join public.opportunity_versions v on v.id = d.version_id where v.opportunity_id = $1 and d.kind = 'certificate'`, [id])
    const editing = await listingPage(id)
    expect(editing).toContain('certificate.pdf')
    expect(editing).not.toContain(`/api/opportunities/documents/${stored!.id}`)
    expect(editing).toContain('Please don’t upload Aadhaar, PAN or passport copies.')

    // Everything but a registration number is there: the draft is kept, the review refused.
    const refused = await saveListingAction(id, { status: 'idle' }, listingForm({ title: 'Placeholder second', cin: '', intent: 'submit' }))
    expect(refused).toMatchObject({ result: { ok: false, code: 'incomplete', fieldErrors: { registrationKind: expect.any(Array) } } })
    // Aadhaar and PAN are refused before anything is stored.
    for (const number of ['2345 6789 0123', 'AAAPA0000A']) {
      expect(await saveListingAction(id, { status: 'idle' }, listingForm({ title: 'Placeholder second', cin: '', registrationType: 'Udyam', registrationNumber: number })))
        .toMatchObject({ result: { ok: false, fieldErrors: { registrationNumber: [REGISTRATION_ERRORS.identity] } } })
    }
    // The form opens with the registration that was chosen, and only its boxes are sent.
    await saveListingAction(id, { status: 'idle' }, listingForm({ title: 'Placeholder second', cin: '', registrationType: 'Udyam', registrationNumber: FAKE_UDYAM }))
    const chosen = await listingPage(id)
    expect(chosen).toMatch(/<option value="other" selected="">/)
    expect(chosen).toContain(`value="${FAKE_UDYAM}"`)
    expect(chosen.match(/<fieldset hidden="" disabled=""/g)).toHaveLength(3)
    expect(await saveListingAction(id, { status: 'idle' }, listingForm({ title: 'Placeholder second', intent: 'submit' }))).toMatchObject({ result: { ok: true } })
    expect((await listingPage(id))).toContain('Waiting for review')

    // Nobody but the managers and the reviewers opens it: it is not marked "show to members".
    const [document] = await world.query(`select d.id from public.opportunity_documents d join public.opportunity_versions v on v.id = d.version_id where v.opportunity_id = $1 and d.kind = 'document'`, [id])
    expect((await open(String(document!.id))).status).toBe(302)
    // The certificate opens for reviewers only, not even for the owner who added it.
    expect((await open(String(stored!.id))).status).toBe(404)
    for (const viewer of [ordinary, outsider, paid]) {
      testApp.signIn(viewer)
      expect((await open(String(document!.id))).status).toBe(404)
      expect((await open(String(stored!.id))).status).toBe(404)
    }
    testApp.signIn(null)
    expect((await open(String(document!.id))).status).toBe(401)
    testApp.signIn(admin)
    expect((await open(String(stored!.id))).status).toBe(302)
    const opened = await open(String(document!.id))
    expect(opened.headers.get('location')).toContain('https://storage.example.com/read/')
    expect(opened.headers.get('cache-control')).toBe('private, no-store')
    expect(storage.createMediaDownloadUrl).toHaveBeenLastCalledWith(expect.objectContaining({ expiresInSeconds: 60 }))
    await world.setMode('off')
    expect((await open(String(document!.id))).status).toBe(404)
  })

  it('refuses a file that is not a PDF, is too big, or sits on another listing’s path', async () => {
    testApp.signIn(org.owner)
    const id = await world.listings.createDraft(org.owner, org.id, (await import('./test-fixtures')).listingContent())
    const path = `opportunity-documents/${org.id}/${id}/${crypto.randomUUID()}.pdf`
    const file = { fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 1000, storagePath: path }
    expect(await prepareListingDocumentAction(id, { ...file, sizeBytes: 11 * 1024 * 1024 })).toMatchObject({ ok: false, error: ERROR_COPY.document_invalid })
    expect(await prepareListingDocumentAction(id, { ...file, mimeType: 'image/png' })).toMatchObject({ ok: false, error: ERROR_COPY.document_invalid })
    expect(await addListingDocumentAction(id, { ...file, storagePath: path.replace(id, live.id) })).toMatchObject({ ok: false, code: 'document_invalid' })
    expect(storage.deleteMediaObject).not.toHaveBeenCalled()
    storage.readMediaObjectPrefix.mockResolvedValueOnce(new TextEncoder().encode('<html>'))
    expect(await addListingDocumentAction(id, file)).toMatchObject({ ok: false, code: 'document_not_pdf' })
    expect(storage.deleteMediaObject).toHaveBeenCalledWith(path)
    storage.headMediaObject.mockResolvedValueOnce({ contentType: 'application/pdf', contentLength: 5 })
    expect(await addListingDocumentAction(id, file)).toMatchObject({ ok: false, code: 'document_invalid' })
  })

  it('deletes a draft together with its files', async () => {
    testApp.signIn(org.owner)
    const id = await world.listings.createDraft(org.owner, org.id, (await import('./test-fixtures')).listingContent())
    await world.addDocument(org.owner, org.id, id)
    await expect(discardListingDraftAction(id, org.slug)).rejects.toThrow(`REDIRECT /organizations/${org.slug}/opportunities`)
    expect(storage.deleteMediaObject).toHaveBeenCalledTimes(1)
    expect(await listingPage(id)).toBe('[NOT_FOUND]')
  })
})

describe('help from Sea N Shore', () => {
  it('opens the support form with the listing’s name, for managers and the contact person', async () => {
    for (const viewer of [org.owner, contact]) {
      testApp.signIn(viewer)
      const html = await listingPage()
      expect(html).toContain('/contact?topic=other&amp;listing=Placeholder+live+listing#contact-form')
      expect(html).toContain(HELP_COPY.link)
      expect(html).toContain(HELP_COPY.text)
    }
  })
})

describe('answering an interested member', () => {
  it('opens one conversation when the contact person accepts', async () => {
    testApp.signIn(contact)
    const first = await answerInterestAction(interestId, 'accepted')
    expect(first).toMatchObject({ ok: true, conversationId: expect.any(String) })
    expect(await answerInterestAction(interestId, 'accepted')).toMatchObject({ ok: false, code: 'request_answered' })
    expect(await listingPage()).toContain('Open the conversation')
    // The conversation belongs to the person who accepted, so the owner is not offered it.
    testApp.signIn(org.owner)
    expect(await listingPage()).not.toContain('Open the conversation')
  })
})
