import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createTrialAdminRepository } from './trial-admin-repository'

/**
 * Auto-pay trial fallback (owner 31 Dec): migration 0140, against the real schema (PGlite, every migration). The
 * checkout check now also allows a 'merchant' trial checkout at the full price (no discount figures, trial_until set);
 * everything 0115 refused is still refused, and the admin switch's readiness check reads the new check as ready.
 */

const root = process.cwd()
const migrationPath = 'infra/aws/database/migrations/0140_trial_merchant_fallback.sql'

function statements(text: string) {
  return text
    .split(/^\s*-- statement-breakpoint\s*$/m)
    .map((part) => part.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n').trim())
    .filter(Boolean)
}

let db: TestDatabase
let member = ''
let priceId = ''

beforeAll(async () => {
  db = await createTestDatabase()
  const [profile] = await db.query(`insert into public.profiles (id, full_name) values (gen_random_uuid(), 'Placeholder Member') returning id`)
  member = String(profile!.id)
  const [price] = await db.query(`select id from public.plan_prices where plan_code = 'creator_pro' and billing_interval = 'month' and active limit 1`)
  priceId = String(price!.id)
}, 120_000)

afterAll(async () => {
  await db?.close()
})

async function checkout(values: { chargeMode: string; couponAmountMinor: number | null; couponPayments: number | null; trialUntil: string | null }) {
  const id = crypto.randomUUID()
  await db.query(
    `insert into public.subscription_checkouts (id, profile_id, created_by, plan_code, plan_price_id, billing_interval, amount_minor, currency, provider, provider_environment,
       provider_subscription_id, status, charge_mode, coupon_amount_minor, coupon_payments, trial_until)
     values ($1::uuid, $2::uuid, $2::uuid, 'creator_pro', $3::uuid, 'month', 10000, 'INR', 'cashfree', 'sandbox', $4::text, 'created', $5::text, $6::bigint, $7::integer, $8::timestamptz)`,
    [id, member, priceId, `snss_${id.replace(/-/g, '')}`, values.chargeMode, values.couponAmountMinor, values.couponPayments, values.trialUntil],
  )
  return id
}

describe('trial fallback check (migration 0140)', () => {
  it('is the only 0140 migration: one statement that replaces the check word for word plus one allowed shape', () => {
    expect(readdirSync(resolve(root, 'infra/aws/database/migrations')).filter((name) => name.startsWith('0140_'))).toEqual(['0140_trial_merchant_fallback.sql'])
    const parts = statements(readFileSync(resolve(root, migrationPath), 'utf8'))
    expect(parts).toHaveLength(1)
    expect(parts[0]).toMatch(/^alter table public\.subscription_checkouts drop constraint if exists subscription_checkouts_coupon_discount_check, add constraint subscription_checkouts_coupon_discount_check check \(/)
    expect(parts[0]).toContain("(charge_mode = 'merchant' and coupon_amount_minor is null and coupon_payments is null and trial_until is not null)")
    expect(parts[0]).not.toMatch(/\b(drop\s+(table|column|type|index)|truncate|delete\s+from|update\s+public\.)\b/i)
  })

  it('allows a full-price merchant trial checkout and still refuses everything 0115 refused', async () => {
    await expect(checkout({ chargeMode: 'merchant', couponAmountMinor: null, couponPayments: null, trialUntil: '2027-02-05T06:00:00.000Z' })).resolves.toBeTruthy()
    // Unchanged: auto with no discount, merchant with a 1-99% discount (with or without a trial).
    await expect(checkout({ chargeMode: 'auto', couponAmountMinor: null, couponPayments: null, trialUntil: null })).resolves.toBeTruthy()
    await expect(checkout({ chargeMode: 'auto', couponAmountMinor: null, couponPayments: null, trialUntil: '2027-02-05T06:00:00.000Z' })).resolves.toBeTruthy()
    await expect(checkout({ chargeMode: 'merchant', couponAmountMinor: 8000, couponPayments: 3, trialUntil: null })).resolves.toBeTruthy()
    // Still refused: merchant with no discount and no trial, half a discount, discount figures on auto, a "discount" at
    // or above the price or below ₹1, more than 36 payments.
    for (const refused of [
      { chargeMode: 'merchant', couponAmountMinor: null, couponPayments: null, trialUntil: null },
      { chargeMode: 'merchant', couponAmountMinor: null, couponPayments: 3, trialUntil: '2027-02-05T06:00:00.000Z' },
      { chargeMode: 'merchant', couponAmountMinor: 8000, couponPayments: null, trialUntil: '2027-02-05T06:00:00.000Z' },
      { chargeMode: 'auto', couponAmountMinor: 8000, couponPayments: 3, trialUntil: null },
      { chargeMode: 'merchant', couponAmountMinor: 10000, couponPayments: 3, trialUntil: null },
      { chargeMode: 'merchant', couponAmountMinor: 99, couponPayments: 3, trialUntil: null },
      { chargeMode: 'merchant', couponAmountMinor: 8000, couponPayments: 37, trialUntil: null },
    ]) {
      await expect(checkout(refused)).rejects.toThrow(/subscription_checkouts_coupon_discount_check/)
    }
  })

  it('a fallback trial checkout cannot lose its trial date, and the admin switch reads the check as ready', async () => {
    const id = await checkout({ chargeMode: 'merchant', couponAmountMinor: null, couponPayments: null, trialUntil: '2027-02-05T06:00:00.000Z' })
    await expect(db.query(`update public.subscription_checkouts set trial_until = null where id = $1::uuid`, [id])).rejects.toThrow(/subscription_checkouts_coupon_discount_check/)
    const repository = createTrialAdminRepository({ query: (text, values) => db.query(text, values) as never })
    await expect(repository.merchantTrialsReady()).resolves.toBe(true)
  })
})
