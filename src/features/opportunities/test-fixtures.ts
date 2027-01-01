import type { DatabaseQueryClient } from '@/lib/db/client'
import type { TestDatabase } from '@/lib/db/test-database'
import { createBrowseRepository } from './browse-repository'
import { createInterestRepository } from './interest-repository'
import { createListingRepository } from './listing-repository'
import type { Query, Transaction } from './db'
import { REVIEW_CHECKS } from './options'
import { createReviewRepository } from './review-repository'
import type { ListingContent } from './schemas'
import { opportunitiesModeCache } from './switch'

/** Test-only: made-up organizations, people and listings for the opportunities tests. */

/** Made-up numbers of the right shape. They belong to nobody. */
export const FAKE_CIN = 'U00000XX0000XXX000000'
export const FAKE_LLPIN = 'AAA-0000'
export const FAKE_UDYAM = 'UDYAM-XX-00-0000000'
export const FAKE_GSTIN = '27AAAAA0000A1Z2'

export const listingContent = (overrides: Partial<ListingContent> = {}): ListingContent => ({
  opportunityType: 'franchise', title: 'Placeholder Harbour Cafe franchise', summary: 'Run a made-up harbour cafe in your city.', sector: 'Food and beverages',
  regions: ['Placeholder City', 'Example Bay'], contactProfileId: null, trackRecord: 'Made-up record: three example outlets.', partnerGets: 'Training and equipment.',
  joiningFeeFrom: 100_000, joiningFeeTo: 200_000, setupCostFrom: 300_000, setupCostTo: 500_000, yearlyCostFrom: null, yearlyCostTo: 50_000,
  moneyNote: 'Example figures.', earningsModel: 'The partner sells food and drinks.', launchSteps: 'First call\nSite visit\nOpening day',
  cin: FAKE_CIN, llpin: null, gstin: null, registrationType: null, registrationNumber: null, notAnOfferConfirmed: true, ...overrides,
})

export function opportunitiesWorld(db: TestDatabase) {
  let sequence = 0
  const query: Query = (text, values) => db.query(text, values)
  const transaction: Transaction = (work) => db.transaction((tx) => work(tx, {
    query: async (text: string, values?: readonly unknown[]) => ({ rows: await tx(text, values) }),
  } as unknown as DatabaseQueryClient))
  const deps = { query, transaction }
  const listings = createListingRepository(deps)
  const reviews = createReviewRepository(deps)
  const browse = createBrowseRepository(deps)
  const interests = createInterestRepository(deps)

  async function profile(name: string, status = 'active') {
    const [row] = await query(`insert into public.profiles (id, full_name, account_status) values (gen_random_uuid(), $1, $2::public.account_status) returning id`, [`Placeholder ${name}`, status])
    return String(row!.id)
  }

  async function administrator(name = 'Admin') {
    const id = await profile(name)
    await query(`insert into public.user_roles (user_id, role) values ($1, 'administrator')`, [id])
    return id
  }

  async function join(companyId: string, userId: string, role = 'member', approved = true) {
    await query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, $3, ${approved ? 'now()' : 'null'})`, [companyId, userId, role])
  }

  async function organization(options: { verified?: boolean } = {}) {
    sequence += 1
    const owner = await profile(`Owner ${sequence}`)
    const [row] = await query(
      `insert into public.companies (slug, name, created_by, is_verified) values ($1, $2, $3, $4) returning id, slug`,
      [`placeholder-harbour-${sequence}`, `Placeholder Harbour ${sequence}`, owner, options.verified ?? true],
    )
    const id = String(row!.id)
    await query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'owner', now()) on conflict do nothing`, [id, owner])
    return { id, slug: String(row!.slug), owner }
  }

  const block = (blocker: string, blocked: string) => query(`insert into public.user_blocks (blocker_id, blocked_id) values ($1, $2)`, [blocker, blocked])
  /** Like saving it in Admin › Site settings: the shared copy is dropped too. */
  const setMode = async (mode: 'off' | 'admins' | 'on') => {
    await query(
      `insert into public.site_settings (key, value) values ('opportunities', $1::jsonb) on conflict (key) do update set value = excluded.value`,
      [JSON.stringify({ mode })],
    )
    opportunitiesModeCache.clear()
  }
  const addDocument = (actorId: string, companyId: string, opportunityId: string, fileName = 'placeholder.pdf') => listings.addDocument(actorId, opportunityId, {
    storagePath: `opportunity-documents/${companyId}/${opportunityId}/${crypto.randomUUID()}.pdf`, fileName, sizeBytes: 1000,
  })

  const addCertificate = (actorId: string, companyId: string, opportunityId: string, fileName = 'placeholder-certificate.pdf') => listings.addDocument(actorId, opportunityId, {
    storagePath: `opportunity-documents/${companyId}/${opportunityId}/${crypto.randomUUID()}.pdf`, fileName, sizeBytes: 1000,
  }, 'certificate')

  async function submittedListing(org: { id: string; owner: string }, content: Partial<ListingContent> = {}) {
    const id = await listings.createDraft(org.owner, org.id, listingContent({ contactProfileId: org.owner, ...content }))
    await addCertificate(org.owner, org.id, id)
    await listings.submit(org.owner, id)
    return id
  }

  async function approve(reviewer: string, opportunityId: string, decision: Partial<{ termMonths: 3 | 6; featured: boolean }> = {}) {
    const review = await reviews.get(reviewer, opportunityId)
    const working = review!.listing.working!
    await reviews.approve(reviewer, opportunityId, { versionId: working.id, submittedAt: working.submittedAt! }, { termMonths: 3, featured: false, checks: REVIEW_CHECKS, ...decision })
  }

  async function liveListing(reviewer: string, org: { id: string; owner: string }, content: Partial<ListingContent> = {}, decision: Partial<{ termMonths: 3 | 6; featured: boolean }> = {}) {
    const id = await submittedListing(org, content)
    await approve(reviewer, id, decision)
    const [row] = await query(`select slug from public.opportunities where id = $1`, [id])
    return { id, slug: String(row!.slug) }
  }

  return { query, transaction, listings, reviews, browse, interests, profile, administrator, join, organization, block, setMode, addDocument, addCertificate, submittedListing, approve, liveListing }
}
