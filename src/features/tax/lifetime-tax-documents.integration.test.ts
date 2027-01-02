import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { INVOICE_COLUMNS, issueMissingTaxDocuments, mapInvoice } from './tax-document-repository'

/**
 * The invoice reads changed for Founding Member keep working on a database without migration 0118 (deploying the
 * code first is safe): the lifetime order id reads as null and the sweep skips lifetime orders.
 */

let db: TestDatabase

beforeAll(async () => {
  db = await createTestDatabase({ skipMigrations: ['0118_lifetime_plan.sql'] })
}, 120_000)

afterAll(async () => {
  await db?.close()
})

describe('before migration 0118', () => {
  it('reads invoices with the lifetime order id as null', async () => {
    expect(await db.query(`select to_regclass('public.lifetime_plan_orders') as t`)).toEqual([{ t: null }])
    const rows = await db.query(`select ${INVOICE_COLUMNS} from public.tax_invoices invoice limit 5`)
    expect(rows.map(mapInvoice).every((invoice) => invoice.lifetimeOrderId === null)).toBe(true)
  })

  it('runs the missing-documents sweep without touching lifetime orders', async () => {
    const transaction = <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
      db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) }))
    await expect(issueMissingTaxDocuments(transaction as never)).resolves.toEqual({ checked: 0, invoices: 0, creditNotes: 0 })
  })
})
