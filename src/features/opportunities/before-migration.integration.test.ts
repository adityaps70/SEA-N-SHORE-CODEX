import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createOpportunityConversationRepository } from './conversation-repository'
import { opportunitiesOpenNow } from './switch'
import { exportOpportunityData } from './account-data'
import { FAKE_CIN, FAKE_GSTIN, FAKE_LLPIN, FAKE_UDYAM, listingContent, opportunitiesWorld } from './test-fixtures'

/** The code is deployed before migrations 0128 and 0129 run: nothing opens and nothing breaks. */
let db: TestDatabase
beforeAll(async () => {
  db = await createTestDatabase({ skipMigrations: ['0128_opportunity_notification_types.sql', '0129_opportunities.sql', '0131_opportunity_registration_types.sql'] })
}, 120_000)
afterAll(async () => { await db?.close() })

describe('before the migrations', () => {
  it('stays off for administrators too, whatever the switch says', async () => {
    const world = opportunitiesWorld(db)
    const administrator = await world.administrator()
    for (const mode of ['off', 'admins', 'on'] as const) {
      await world.setMode(mode)
      expect(await opportunitiesOpenNow(administrator, world.query)).toBe(false)
    }
  })

  it('messaging finds no opportunity conversation, inside a transaction too', async () => {
    const found = await db.transaction(async (tx) => {
      const result = await createOpportunityConversationRepository({ query: tx }).findByConversation(crypto.randomUUID())
      return [result, (await tx('select 1 as alive'))[0]!.alive]
    })
    expect(found).toEqual([null, 1])
  })
})

/** The registration choice is deployed before migration 0131 runs: listings keep working with the CIN or the GST number. */
describe('before the registration migration', () => {
  let earlier: TestDatabase
  beforeAll(async () => { earlier = await createTestDatabase({ skipMigrations: ['0131_opportunity_registration_types.sql'] }) }, 120_000)
  afterAll(async () => { await earlier?.close() })

  it('runs a whole listing on the CIN or the GST number, and refuses the others plainly', async () => {
    const world = opportunitiesWorld(earlier)
    const org = await world.organization()
    const reviewer = await world.administrator()
    expect(await world.listings.acceptsEveryRegistration()).toBe(false)
    const live = await world.liveListing(reviewer, org, { cin: null, gstin: FAKE_GSTIN })
    await world.listings.startEdit(org.owner, live.id)
    await world.listings.saveDraft(org.owner, live.id, listingContent({ contactProfileId: org.owner }))
    const listing = (await world.listings.getForManager(org.owner, org.id, live.id))!
    expect(listing.live!.content).toMatchObject({ gstin: FAKE_GSTIN, llpin: null, registrationType: null, registrationNumber: null })
    expect(listing.working!.content.cin).toBe(FAKE_CIN)
    expect(await world.browse.getBySlug(await world.profile('Early viewer'), live.slug)).toMatchObject({ title: 'Placeholder Harbour Cafe franchise' })
    expect(await exportOpportunityData(world.query, org.owner)).toHaveProperty('opportunityListingsWritten')
    for (const given of [{ llpin: FAKE_LLPIN }, { registrationType: 'Udyam', registrationNumber: FAKE_UDYAM }]) {
      await expect(world.listings.saveDraft(org.owner, live.id, listingContent({ cin: null, ...given }))).rejects.toMatchObject({ code: 'registration_later' })
    }
  })
})
