import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createAccountDeletionRepository } from '@/features/account-deletion/repository'
import { createAccountExportRepository } from '@/features/account-export/repository'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { countOpportunityData, deleteOpportunityData, exportOpportunityData } from './account-data'
import { FAKE_CIN, listingContent, opportunitiesWorld } from './test-fixtures'

/** Account deletion, account export and organization closing, with the real SQL. */
let db: TestDatabase
let world: ReturnType<typeof opportunitiesWorld>
let admin: string

beforeAll(async () => {
  db = await createTestDatabase()
  world = opportunitiesWorld(db)
  admin = await world.administrator()
}, 120_000)
afterAll(async () => { await db.close() })

const deletion = () => createAccountDeletionRepository({ query: db.query, transaction: db.transaction })
const count = async (table: string, where: string, value: string) => Number((await world.query(`select count(*)::int as count from public.${table} where ${where}`, [value]))[0]!.count)

describe('deleting an account', () => {
  it('removes the member’s requests, reports, views and conversations of this section', async () => {
    const org = await world.organization()
    const listing = await world.liveListing(admin, org)
    const member = await world.profile('Leaver')
    const { interestId } = await world.interests.send(member, { opportunityId: listing.id, note: 'Placeholder note' })
    await world.interests.decide(org.owner, interestId, 'accepted')
    await world.browse.recordView(member, listing.id)
    await world.browse.report(member, { opportunityId: listing.id, reason: 'other', details: 'Placeholder' })

    expect((await deletion().getDeletionPlan(member)).deleted).toContain('1 request you sent in Opportunities')
    await deletion().finalizeAccountDeletion(member)
    expect(await count('opportunity_interests', 'member_profile_id = $1', member)).toBe(0)
    expect(await count('opportunity_reports', 'reporter_profile_id = $1', member)).toBe(0)
    expect(await count('opportunity_views', 'viewer_profile_id = $1', member)).toBe(0)
    expect(await count('opportunity_conversations', 'member_profile_id = $1', member)).toBe(0)
    expect(await count('opportunities', 'id = $1', listing.id)).toBe(1)
  })

  it('removes the listings and files of an organization left without a manager', async () => {
    const org = await world.organization()
    const id = await world.listings.createDraft(org.owner, org.id, listingContent({ contactProfileId: org.owner }))
    await world.addDocument(org.owner, org.id, id)
    await world.addCertificate(org.owner, org.id, id)
    await world.listings.submit(org.owner, id)
    await world.approve(admin, id)
    // An edit in progress shares the approved version's files: each is returned once.
    await world.listings.startEdit(org.owner, id)
    const files = await world.query(`select distinct d.storage_path from public.opportunity_documents d join public.opportunity_versions v on v.id = d.version_id where v.opportunity_id = $1`, [id])

    expect((await deletion().getDeletionPlan(org.owner)).organizations[0]!.summary).toBe('Page stays; its 1 opportunity listing will be removed')
    const result = await deletion().finalizeAccountDeletion(org.owner)
    expect(files).toHaveLength(2)
    expect([...result.mediaPaths].sort()).toEqual(files.map((file) => String(file.storage_path)).sort())
    expect(await count('opportunities', 'id = $1', id)).toBe(0)
  })

  it('keeps another manager’s listings, without the name, and hides one that lost its contact person', async () => {
    const org = await world.organization()
    const second = await world.profile('Second owner')
    await world.join(org.id, second, 'owner')
    const listing = await world.liveListing(admin, org)
    const reader = await world.profile('Reader')
    expect(await world.browse.getBySlug(reader, listing.slug)).not.toBeNull()

    const result = await deletion().finalizeAccountDeletion(org.owner)
    expect(result.mediaPaths).toEqual([])
    expect(await world.browse.getBySlug(reader, listing.slug)).toBeNull()
    const kept = await world.listings.getForManager(second, org.id, listing.id)
    expect(kept).toMatchObject({ hiddenContact: true, live: { contactName: null } })
    expect(await count('opportunity_versions', '$1 in (contact_profile_id, created_by, submitted_by, reviewed_by)', org.owner)).toBe(0)
  })

  it('lets a reviewer’s account be deleted too', async () => {
    const reviewer = await world.administrator('Leaving reviewer')
    const org = await world.organization()
    const listing = await world.liveListing(reviewer, org)
    await world.reviews.takeDown(reviewer, listing.id, 'Placeholder reason')
    await deletion().finalizeAccountDeletion(reviewer)
    expect(await count('opportunities', 'id = $1 and taken_down_by is null', listing.id)).toBe(1)
  })
})

describe('downloading my data', () => {
  it('includes the member’s own requests, reports and texts, and nobody else’s or the registration numbers', async () => {
    const org = await world.organization()
    const listing = await world.liveListing(admin, org)
    const member = await world.profile('Exporter')
    await world.interests.send(member, { opportunityId: listing.id, note: 'Placeholder export note' })
    await world.interests.send(await world.profile('Somebody else'), { opportunityId: listing.id, note: 'Not yours' })
    await world.browse.report(member, { opportunityId: listing.id, reason: 'scam', details: null })

    const exporter = createAccountExportRepository({ query: db.query })
    const mine = await exporter.exportAccountData(member)
    expect(mine.opportunityRequests).toEqual([expect.objectContaining({ note: 'Placeholder export note', notice_text: expect.any(String) })])
    expect(mine.opportunityReports).toHaveLength(1)
    expect(mine.opportunityListingsWritten).toEqual([])
    expect(JSON.stringify(mine)).not.toContain('Not yours')

    const owner = await exporter.exportAccountData(org.owner)
    expect(owner.opportunityListingsWritten).toHaveLength(1)
    expect(JSON.stringify(owner.opportunityListingsWritten)).not.toContain(FAKE_CIN)
  })
})

describe('closing an organization', () => {
  it('hides its listings everywhere, keeps the rows, and shows them again when it reopens', async () => {
    const org = await world.organization()
    const listing = await world.liveListing(admin, org)
    const member = await world.profile('Watcher')
    await world.interests.send(member, { opportunityId: listing.id, note: null })
    await world.query(`update public.companies set closed_at = now(), closed_reason = 'Placeholder reason' where id = $1`, [org.id])

    expect(await world.browse.getBySlug(member, listing.slug)).toBeNull()
    expect((await world.interests.listForMember(member, true))[0]).toMatchObject({ status: 'waiting', listing: null })
    expect(await world.interests.listForListing(org.owner, org.id, listing.id)).toEqual([])
    expect(await count('opportunities', 'id = $1', listing.id)).toBe(1)

    await world.query(`update public.companies set closed_at = null, closed_reason = null where id = $1`, [org.id])
    expect(await world.browse.getBySlug(member, listing.slug)).not.toBeNull()
  })
})

describe('before migration 0129 has run', () => {
  it('finds nothing and changes nothing', async () => {
    const statements: string[] = []
    const query = async (text: string) => { statements.push(text); return [{ present: false }] }
    expect(await countOpportunityData(query, 'p', ['c'])).toEqual({ requests: 0, listings: new Map() })
    expect(await deleteOpportunityData(query, 'p', ['c'])).toEqual([])
    expect(await exportOpportunityData(query, 'p')).toEqual({})
    expect(statements.every((text) => text.includes('to_regclass'))).toBe(true)
  })
})
