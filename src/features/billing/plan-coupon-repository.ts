import type { QueryResultRow } from 'pg'
import { query as databaseQuery, type DatabaseQueryClient } from '@/lib/db/client'
import { recordPaymentAudit } from '@/features/payments/audit'
import type { PaymentCurrency } from '@/features/payments/types'
import type { PlanCoupon, PlanCouponInput } from './plan-coupons'
import { isBillingInterval, isPaidPlanCode, type BillingInterval, type BillingSubject, type PaidPlanCode } from './plans'

type Row = QueryResultRow & Record<string, unknown>
type Query = (text: string, values?: readonly unknown[]) => Promise<Row[]>

const iso = (value: unknown) => (value instanceof Date ? value.toISOString() : value ? new Date(String(value)).toISOString() : null)
const intOrNull = (value: unknown) => (value === null || value === undefined ? null : Number(value))

export function mapPlanCoupon(row: Row): PlanCoupon {
  return {
    id: String(row.id),
    code: String(row.code),
    note: row.note ? String(row.note) : null,
    planCodes: ((row.plan_codes as unknown[]) ?? []).filter(isPaidPlanCode),
    intervals: ((row.intervals as unknown[]) ?? []).filter(isBillingInterval),
    discountKind: row.discount_kind === 'percent' ? 'percent' : 'free_months',
    percentOff: intOrNull(row.percent_off),
    freeMonths: intOrNull(row.free_months),
    periods: Number(row.periods ?? 1),
    newSubscribersOnly: Boolean(row.new_subscribers_only),
    usageLimit: intOrNull(row.usage_limit),
    perSubjectLimit: intOrNull(row.per_subject_limit),
    validFrom: iso(row.valid_from),
    validUntil: iso(row.valid_until),
    disabledAt: iso(row.disabled_at),
    createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
  }
}

function subjectOf(subject: BillingSubject) {
  return subject.kind === 'profile' ? { profileId: subject.profileId, companyId: null } : { profileId: null, companyId: subject.companyId }
}

/**
 * A use counts while its checkout waits for the member (a day) or their bank (a week), and for good once the mandate
 * was approved. An abandoned or refused setup frees its use without any job.
 */
const USE_COUNTS_SQL = `(c.activated_at is not null
  or (c.status = 'created' and c.created_at > now() - interval '1 day')
  or (c.status = 'pending_approval' and c.created_at > now() - interval '7 days'))`

export type CouponRedemptionInsert = {
  couponId: string
  checkoutId: string
  subject: BillingSubject
  code: string
  coupon: Pick<PlanCoupon, 'discountKind' | 'percentOff' | 'freeMonths' | 'periods'>
  baseAmountMinor: number
  /** Owner (6 Dec): the price's currency (INR when absent). */
  currency?: PaymentCurrency
  freeUntil: Date
  createdBy: string
}

/** The coupon steps of a checkout, inside its transaction (the coupon row is locked while its uses are counted). */
export type CouponGate = {
  findByCode(code: string): Promise<PlanCoupon | null>
  lockByCode(tx: DatabaseQueryClient, code: string): Promise<PlanCoupon | null>
  usage(tx: DatabaseQueryClient, couponId: string, subject: BillingSubject): Promise<{ total: number; mine: number }>
  /** True when the member or organization ever had an approved auto-pay mandate for this plan. */
  hadPaidPlan(tx: DatabaseQueryClient, subject: BillingSubject, plan: PaidPlanCode): Promise<boolean>
  insertRedemption(tx: DatabaseQueryClient, input: CouponRedemptionInsert): Promise<void>
  couponIdForCheckout(checkoutId: string): Promise<string | null>
}

export function createSqlCouponGate(query: Query = (text, values) => databaseQuery<Row>(text, values)): CouponGate {
  return {
    async findByCode(code) {
      const rows = await query(`select * from public.plan_coupons where code = $1::text limit 1`, [code])
      return rows[0] ? mapPlanCoupon(rows[0]) : null
    },
    async lockByCode(tx, code) {
      const result = await tx.query<Row>(`select * from public.plan_coupons where code = $1::text for update`, [code])
      return result.rows[0] ? mapPlanCoupon(result.rows[0]) : null
    },
    async usage(tx, couponId, subject) {
      const { profileId, companyId } = subjectOf(subject)
      const result = await tx.query<Row>(
        `select count(*)::int as total,
                count(*) filter (where r.profile_id is not distinct from $2::uuid and r.company_id is not distinct from $3::uuid)::int as mine
           from public.plan_coupon_redemptions r
           join public.subscription_checkouts c on c.id = r.checkout_id
          where r.coupon_id = $1::uuid and ${USE_COUNTS_SQL}`,
        [couponId, profileId, companyId],
      )
      return { total: Number(result.rows[0]?.total ?? 0), mine: Number(result.rows[0]?.mine ?? 0) }
    },
    async hadPaidPlan(tx, subject, plan) {
      const { profileId, companyId } = subjectOf(subject)
      const result = await tx.query<Row>(
        `select 1 from public.subscription_checkouts
          where plan_code = $1::text and activated_at is not null
            and profile_id is not distinct from $2::uuid and company_id is not distinct from $3::uuid
          limit 1`,
        [plan, profileId, companyId],
      )
      return result.rows.length > 0
    },
    async insertRedemption(tx, input) {
      const { profileId, companyId } = subjectOf(input.subject)
      await tx.query(
        `insert into public.plan_coupon_redemptions (
           coupon_id, checkout_id, profile_id, company_id, code, discount_kind, percent_off, free_months, periods,
           base_amount_minor, free_until, created_by
         ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text, $7::int, $8::int, $9::int, $10::bigint, $11::timestamptz, $12::uuid)`,
        [
          input.couponId, input.checkoutId, profileId, companyId, input.code, input.coupon.discountKind, input.coupon.percentOff,
          input.coupon.freeMonths, input.coupon.periods, input.baseAmountMinor, input.freeUntil.toISOString(), input.createdBy,
        ],
      )
      await recordPaymentAudit(tx, {
        actorType: 'member',
        actorProfileId: input.createdBy,
        subjectType: 'subscription_checkout',
        subjectId: input.checkoutId,
        action: 'coupon_applied',
        amountMinor: input.baseAmountMinor,
        currency: input.currency ?? 'INR',
        provider: 'cashfree',
        details: { couponId: input.couponId, code: input.code, freeUntil: input.freeUntil.toISOString() },
      })
    },
    async couponIdForCheckout(checkoutId) {
      const rows = await query(`select coupon_id from public.plan_coupon_redemptions where checkout_id = $1::uuid limit 1`, [checkoutId])
      return rows[0] ? String(rows[0].coupon_id) : null
    },
  }
}

export type AdminCouponRow = PlanCoupon & { uses: number; activeUses: number }

export type AdminCouponUseRow = {
  id: string
  code: string
  subjectKind: 'member' | 'organization'
  subjectName: string
  planCode: PaidPlanCode
  interval: BillingInterval
  checkoutStatus: string
  freeUntil: string
  usedAt: string
  approvedAt: string | null
  /** Owner (6 Dec): the checkout's currency, for the amounts in the uses log. */
  currency: PaymentCurrency
  /**
   * Plan coupons, Part B: a 1–99% use, from the figures stored on its checkout: the discounted price, how many payments
   * it lasts, how many were paid and how many discounted payments are left. Null for free time (Part A).
   */
  discount: { percentOff: number | null; amountMinor: number; payments: number; paid: number; left: number } | null
}

export class PlanCouponExistsError extends Error {
  constructor() { super('plan_coupon_exists'); this.name = 'PlanCouponExistsError' }
}

/** Admin › Billing › Coupons. */
export function createPlanCouponRepository(query: Query = (text, values) => databaseQuery<Row>(text, values)) {
  return {
    async list(): Promise<AdminCouponRow[]> {
      const rows = await query(
        `select p.*,
                (select count(*) from public.plan_coupon_redemptions r join public.subscription_checkouts c on c.id = r.checkout_id
                  where r.coupon_id = p.id and ${USE_COUNTS_SQL})::int as uses,
                (select count(*) from public.plan_coupon_redemptions r join public.subscription_checkouts c on c.id = r.checkout_id
                  where r.coupon_id = p.id and c.activated_at is not null)::int as active_uses
           from public.plan_coupons p
          order by p.created_at desc
          limit 500`,
      )
      return rows.map((row) => ({ ...mapPlanCoupon(row), uses: Number(row.uses ?? 0), activeUses: Number(row.active_uses ?? 0) }))
    },

    async create(input: PlanCouponInput, actorProfileId: string): Promise<PlanCoupon> {
      const rows = await query(
        `insert into public.plan_coupons (
           code, note, plan_codes, intervals, discount_kind, percent_off, free_months, periods, new_subscribers_only,
           usage_limit, per_subject_limit, valid_from, valid_until, created_by
         ) values ($1::text, $2::text, $3::text[], $4::text[], $5::text, $6::int, $7::int, $8::int, $9::boolean,
           $10::int, $11::int, $12::timestamptz, $13::timestamptz, $14::uuid)
         on conflict (code) do nothing
         returning *`,
        [
          input.code, input.note, input.planCodes, input.intervals, input.discountKind, input.percentOff, input.freeMonths,
          input.periods, input.newSubscribersOnly, input.usageLimit, input.perSubjectLimit, input.validFrom, input.validUntil, actorProfileId,
        ],
      )
      if (!rows[0]) throw new PlanCouponExistsError()
      return mapPlanCoupon(rows[0])
    },

    async setDisabled(id: string, disabled: boolean) {
      const rows = await query(
        `update public.plan_coupons set disabled_at = case when $2::boolean then coalesce(disabled_at, now()) else null end, updated_at = now()
          where id = $1::uuid returning *`,
        [id, disabled],
      )
      return rows[0] ? mapPlanCoupon(rows[0]) : null
    },

    /** The uses log: newest first, with the member's or organization's name for the administrator. */
    async listUses(limit = 200): Promise<AdminCouponUseRow[]> {
      const rows = await query(
        `select r.id, r.code, r.free_until, r.created_at, r.profile_id, r.company_id, r.percent_off,
                c.plan_code, c.billing_interval, c.status, c.activated_at, c.charge_mode, c.coupon_amount_minor, c.coupon_payments, c.currency,
                (select count(*) from public.subscription_payments sp
                  where sp.checkout_id = c.id and sp.payment_type = 'CHARGE' and sp.status = 'success'
                    and coalesce(sp.raw_status, '') <> 'DUPLICATE_CYCLE')::int as paid_cycles,
                coalesce(nullif(btrim(p.full_name), ''), 'Member') as member_name, co.name as company_name
           from public.plan_coupon_redemptions r
           join public.subscription_checkouts c on c.id = r.checkout_id
           left join public.profiles p on p.id = r.profile_id
           left join public.companies co on co.id = r.company_id
          order by r.created_at desc
          limit $1::int`,
        [Math.max(1, Math.min(limit, 500))],
      )
      return rows.map((row) => ({
        id: String(row.id),
        code: String(row.code),
        subjectKind: row.company_id ? 'organization' : 'member',
        subjectName: row.company_id ? String(row.company_name ?? 'Organization') : String(row.member_name ?? 'Member'),
        planCode: isPaidPlanCode(row.plan_code) ? row.plan_code : 'creator_pro',
        interval: isBillingInterval(row.billing_interval) ? row.billing_interval : 'month',
        checkoutStatus: String(row.status),
        freeUntil: iso(row.free_until) ?? '',
        usedAt: iso(row.created_at) ?? '',
        approvedAt: iso(row.activated_at),
        currency: row.currency === 'USD' ? 'USD' : 'INR',
        discount: row.charge_mode === 'merchant' && row.coupon_amount_minor !== null && row.coupon_payments !== null
          ? (() => {
              const payments = Number(row.coupon_payments)
              const paid = Number(row.paid_cycles ?? 0)
              return { percentOff: intOrNull(row.percent_off), amountMinor: Number(row.coupon_amount_minor), payments, paid, left: Math.max(0, payments - paid) }
            })()
          : null,
      }))
    },
  }
}

export const sqlCouponGate = createSqlCouponGate()
export const planCouponRepository = createPlanCouponRepository()
