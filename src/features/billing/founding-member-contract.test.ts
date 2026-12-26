import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { SITE_SETTING_DEFAULTS } from '@/features/site-settings/schemas'
import {
  BILLING_INTERVALS,
  FIRST_CHARGE_FALLBACK_DAYS,
  INTERVAL_MONTHS,
  MANDATE_TRIAL_MONTHS,
  MANDATE_TRIAL_REMINDER_DAYS,
  MANDATE_TRIALS_FROM,
  PAID_PLAN_CODES,
  PLAN_LABELS,
  PLAN_PRICES,
  RENEWAL_GRACE_DAYS,
  TRIAL_CANCEL_NOTICE_DAYS,
  TRIAL_MONTHS,
  TRIAL_REMINDER_DAYS,
  trialCancelBy,
  trialEndsAt,
} from './plans'
import { trialOffer } from './trials'
import { TRIAL_BILLING_PROVIDER } from './subscription-types'

/**
 * Founding Member, Lifetime: existing plans, trials and prices stay exactly as they are. The values below were copied
 * from the code on 26 Dec 2026, before the Founding Member work; the database half builds the schema twice, with and
 * without migration 0118, and compares everything the price list, trials, checkouts and coupons read.
 */

const MIGRATION = '0118_lifetime_plan.sql'
const migrationText = readFileSync(resolve(process.cwd(), 'infra/aws/database/migrations', MIGRATION), 'utf8')

describe('price list and trial terms in code (snapshot before the Founding Member plan)', () => {
  it('keeps every public price, plan and interval', () => {
    expect(PAID_PLAN_CODES).toEqual(['creator_pro', 'organization_pro'])
    expect(BILLING_INTERVALS).toEqual(['month', 'half_year', 'year'])
    expect(INTERVAL_MONTHS).toEqual({ month: 1, half_year: 6, year: 12 })
    expect(PLAN_PRICES).toEqual({
      creator_pro: { month: 9900, year: 99900 },
      organization_pro: { month: 199900, half_year: 1000000, year: 1499900 },
    })
    expect(PLAN_LABELS).toEqual({ creator_pro: 'Creator Pro', organization_pro: 'Organization Pro' })
    expect(RENEWAL_GRACE_DAYS).toBe(3)
    expect(FIRST_CHARGE_FALLBACK_DAYS).toBe(4)
  })

  it('keeps the trial terms and the 1 January 2027 auto-pay trial switch', () => {
    expect(TRIAL_MONTHS).toEqual({ creator_pro: 3, organization_pro: 2 })
    expect(MANDATE_TRIALS_FROM.toISOString()).toBe('2026-12-31T18:30:00.000Z')
    expect(MANDATE_TRIAL_MONTHS).toBe(1)
    expect(TRIAL_REMINDER_DAYS).toEqual([7, 1])
    expect(MANDATE_TRIAL_REMINDER_DAYS).toEqual([7, 3])
    expect(TRIAL_CANCEL_NOTICE_DAYS).toBe(2)
    expect(TRIAL_BILLING_PROVIDER).toBe('trial')
    expect(trialEndsAt(new Date('2026-12-20T06:00:00.000Z'), 'creator_pro').toISOString()).toBe('2027-03-20T06:00:00.000Z')
    expect(trialCancelBy(new Date('2027-02-09T06:00:00.000Z')).toISOString()).toBe('2027-02-06T18:30:00.000Z')
  })

  it('offers the same trial to the same member before and after the switch date', () => {
    const subject = { kind: 'profile' as const, profileId: '44444444-4444-4444-8444-444444444444' }
    const settings = SITE_SETTING_DEFAULTS.plan_trials_2027
    const base = { subject, settings, outsideIndia: false, trial: null, currentAccess: null }
    expect(trialOffer({ ...base, now: new Date('2026-12-26T06:00:00.000Z') })).toEqual({ kind: 'no_payment', endsAt: new Date('2027-03-26T06:00:00.000Z') })
    expect(trialOffer({ ...base, now: new Date('2027-01-05T06:00:00.000Z') })).toEqual({ kind: 'mandate', endsAt: new Date('2027-02-05T06:00:00.000Z') })
    expect(trialOffer({ ...base, now: new Date('2027-01-05T06:00:00.000Z'), outsideIndia: true })).toEqual({ kind: 'none', reason: 'outside_india' })
  })

  it('keeps the other billing switches at their defaults', () => {
    expect(SITE_SETTING_DEFAULTS.plan_trials_2027).toEqual({ earlyAccessProfileIds: [], earlyAccessCompanyIds: [], testTrialDays: null, refundWindow48h: false, trialsOutsideIndia: false })
    expect(SITE_SETTING_DEFAULTS.partial_discount_coupons).toEqual({ enabledForMembers: false })
    expect(SITE_SETTING_DEFAULTS.founding_member_plan.enabled).toBe(false)
  })
})

describe('migration 0118 leaves plans, trials, prices and coupons alone', () => {
  it('never names the price, trial, checkout, payment or coupon tables', () => {
    for (const table of ['plan_prices', 'plan_trials', 'subscription_checkouts', 'subscription_payments', 'plan_coupons', 'plan_coupon_redemptions', 'plan_entitlements', 'site_settings']) {
      const code = migrationText.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
      expect(code, table).not.toMatch(new RegExp(`\\b${table}\\b`))
    }
  })

  it('is split into statements that end with a semicolon, with one relaxed rule: tax_invoices.order_id may be empty', () => {
    const statements = migrationText.split(/^\s*-- statement-breakpoint\s*$/m)
      .map((part) => part.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n').trim())
      .filter(Boolean)
    for (const statement of statements) {
      expect(statement.endsWith(';'), statement.slice(0, 80)).toBe(true)
      expect(statement).not.toMatch(/\b(drop\s+(table|column|type|schema|index|function|trigger|constraint)|truncate|delete\s+from|update\s+public\.|alter\s+column\s+\w+\s+type|concurrently|security\s+definer)\b/i)
    }
    const relaxed = statements.filter((statement) => /drop\s+not\s+null/i.test(statement))
    expect(relaxed).toEqual(['alter table public.tax_invoices alter column order_id drop not null;'])
  })
})

describe('the database reads the same with and without migration 0118', () => {
  let before: TestDatabase
  let after: TestDatabase

  beforeAll(async () => {
    ;[before, after] = await Promise.all([createTestDatabase({ skipMigrations: [MIGRATION] }), createTestDatabase()])
  }, 240_000)

  afterAll(async () => {
    await Promise.all([before?.close(), after?.close()])
  })

  const both = async (sql: string) => [await before.query(sql), await after.query(sql)] as const

  it('has the same price list, active and retired', async () => {
    const [was, is] = await both(
      `select plan_code, billing_interval, amount_minor::text as amount_minor, currency, active, admin_only, provider
       from public.plan_prices order by plan_code, billing_interval, amount_minor, active`,
    )
    expect(is).toEqual(was)
    const active = is.filter((row) => row.active && !row.admin_only).map((row) => [row.plan_code, row.billing_interval, Number(row.amount_minor)])
    expect(active).toEqual([
      ['creator_pro', 'month', 9900],
      ['creator_pro', 'year', 99900],
      ['organization_pro', 'half_year', 1000000],
      ['organization_pro', 'month', 199900],
      ['organization_pro', 'year', 1499900],
    ])
  })

  it('has the same columns, constraints and indexes on every plan, trial, price, checkout and coupon table', async () => {
    const tables = `('plan_prices', 'plan_trials', 'subscription_checkouts', 'subscription_payments', 'plan_coupons', 'plan_coupon_redemptions', 'plan_entitlements', 'site_settings')`
    const columns = await both(
      `select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns
       where table_schema = 'public' and table_name in ${tables} order by table_name, column_name`,
    )
    expect(columns[0].length).toBeGreaterThan(50)
    expect(columns[1]).toEqual(columns[0])
    const constraints = await both(
      `select c.conrelid::regclass::text as table_name, c.conname, pg_get_constraintdef(c.oid) as definition from pg_constraint c
       where c.conrelid::regclass::text in ${tables}
       order by 1, 2`,
    )
    expect(constraints[0].length).toBeGreaterThan(20)
    expect(constraints[1]).toEqual(constraints[0])
    const indexes = await both(`select tablename, indexname, indexdef from pg_indexes where schemaname = 'public' and tablename in ${tables} order by 1, 2`)
    expect(indexes[1]).toEqual(indexes[0])
  })

  it('adds only the lifetime check to account_subscriptions; its columns and every other rule are unchanged', async () => {
    const [wasColumns, isColumns] = await both(
      `select column_name, data_type, is_nullable, column_default from information_schema.columns
       where table_schema = 'public' and table_name = 'account_subscriptions' order by column_name`,
    )
    expect(isColumns).toEqual(wasColumns)
    const [was, is] = await both(
      `select conname, pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'public.account_subscriptions'::regclass order by conname`,
    )
    expect(is.filter((row) => row.conname !== 'account_subscriptions_lifetime_check')).toEqual(was)
    expect(is.map((row) => row.conname)).toContain('account_subscriptions_lifetime_check')
  })

  it('still accepts the existing kinds of member plan row: a paid plan and a trial', async () => {
    for (const db of [before, after]) {
      const [profile] = await db.query(`insert into public.profiles (id, full_name) values (gen_random_uuid(), 'Placeholder Member') returning id`)
      const [other] = await db.query(`insert into public.profiles (id, full_name) values (gen_random_uuid(), 'Placeholder Member B') returning id`)
      await db.query(
        `insert into public.account_subscriptions (profile_id, plan_code, status, billing_provider, provider_subscription_id, current_period_ends_at)
         values ($1, 'creator_pro', 'active', 'cashfree', 'snss_placeholder_a', now() + interval '1 month'),
                ($2, 'creator_pro', 'trialing', 'trial', 'trial_placeholder_b', now() + interval '3 months')`,
        [profile!.id, other!.id],
      )
      const rows = await db.query(`select status, billing_provider from public.account_subscriptions where profile_id in ($1, $2) order by status`, [profile!.id, other!.id])
      expect(rows).toEqual([{ status: 'active', billing_provider: 'cashfree' }, { status: 'trialing', billing_provider: 'trial' }])
    }
  })
})
