import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createOpportunityConversationRepository } from './conversation-repository'
import { readOpportunitiesSwitch } from './switch'
import { opportunitiesWorld } from './test-fixtures'

/** The code is deployed before migrations 0128 and 0129 run: nothing opens and nothing breaks. */
let db: TestDatabase
beforeAll(async () => {
  db = await createTestDatabase({ skipMigrations: ['0128_opportunity_notification_types.sql', '0129_opportunities.sql'] })
}, 120_000)
afterAll(async () => { await db?.close() })

describe('before the migrations', () => {
  it('stays off for administrators too, whatever the switch says', async () => {
    const world = opportunitiesWorld(db)
    const administrator = await world.administrator()
    for (const mode of ['off', 'admins', 'on'] as const) {
      await world.setMode(mode)
      expect((await readOpportunitiesSwitch(world.query, administrator)).open).toBe(false)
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
