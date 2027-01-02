import type { QueryResultRow } from 'pg'
import { query as databaseQuery, type DatabaseQueryClient } from '@/lib/db/client'
import { recordPaymentAudit } from '@/features/payments/audit'
import type { CashfreeMode } from '@/features/payments/types'
import { isBillingInterval, isPublicBillingInterval, type BillingInterval, type BillingSubject, type PaidPlanCode } from './plans'
import { mapAccess, mapCheckout, mapPayment, mapPlanPrice, mapTrial } from './subscription-store'
import { LIFETIME_BILLING_PROVIDER } from './founding-member'
import { FIRST_CHARGE_SENT_DETAIL, OPEN_CHECKOUT_STATUSES, SUBJECT_PAYMENTS_LIMIT, type AccessRecord, type CheckoutRecord, type PaymentRecord, type PlanPrice, type TrialRecord, type TrialTerms } from './subscription-types'

/** A timestamp column (a Date from pg, or text) as an ISO string; null when empty or not a time. */
function isoOrNull(value: unknown) {
  const date = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null
}

type Row = QueryResultRow & Record<string, unknown>
type Query = (text: string, values?: readonly unknown[]) => Promise<Row[]>

function subjectColumns(subject: BillingSubject) {
  return subject.kind === 'profile'
    ? { column: 'profile_id' as const, id: subject.profileId }
    : { column: 'company_id' as const, id: subject.companyId }
}

export class PlanPriceError extends Error {
  constructor(readonly code: 'price_invalid' | 'price_unchanged') {
    super(code)
    this.name = 'PlanPriceError'
  }
}

export type SubjectBilling = {
  /** The row that grants the plan now, else the most recent one (for "ended on …"). */
  access: AccessRecord | null
  accessIsCurrent: boolean
  /** The mandate behind `access`, when it is a Cashfree subscription. */
  checkout: CheckoutRecord | null
  /** A newer mandate still waiting for approval, if any (shown as "waiting for your bank"). */
  pendingCheckout: CheckoutRecord | null
  payments: PaymentRecord[]
  /** The subject's free trial, whenever it ran (null: never had one, so one can be started). */
  trial: TrialRecord | null
  /** Plan coupons, Part B: successful charges of `checkout` when it is a 'merchant' mandate (else left out). */
  paidCycles?: number
}

export type AdminTrialRow = {
  trial: TrialRecord
  /**
   * The access row the trial granted, as it is now. No-payment trial: its 'trial' row (trialing, expired, or converted
   * to a mandate). Auto-pay trial: its mandate's 'cashfree' row (found by the checkout's provider subscription id).
   */
  access: AccessRecord | null
  subjectName: string
  subjectHref: string
  /** Auto-pay trial: the checkout whose approved mandate started it (plan_trials.checkout_id); null otherwise. */
  checkout: CheckoutRecord | null
  /**
   * Auto-pay trial: the first successful charge on its mandate after the trial started (the first payment); until
   * there is one, the latest charge attempt since then (pending or failed); null before any.
   */
  firstCharge: PaymentRecord | null
  /** Auto-pay trial on a paused mandate: when it was paused (the latest 'mandate_paused' payment audit event). */
  pausedAt: string | null
}

export type AdminSubscriptionRow = {
  access: AccessRecord
  /** Grants the plan right now. */
  current: boolean
  subjectName: string
  subjectHref: string
  checkout: CheckoutRecord | null
}

export type AdminPaymentRow = PaymentRecord & { subjectName: string; planCode: PaidPlanCode; interval: BillingInterval }

export function createSubscriptionRepository(input: { query?: Query } = {}) {
  const queryRows: Query = input.query ?? ((text, values) => databaseQuery<Row>(text, values))

  /**
   * The active prices members can buy. Never an admin-only test price (owner 2 Dec): this list feeds the public pages,
   * their shared cache, plan cards and the billing pages.
   */
  async function listActivePrices(): Promise<PlanPrice[]> {
    const rows = await queryRows(
      `select * from public.plan_prices where active and not admin_only order by plan_code asc, billing_interval asc`,
    )
    return rows.map(mapPlanPrice).filter((price) => !price.adminOnly)
  }

  /** Owner (2 Dec): the admin-only test prices (Admin › Billing), newest first; `activeOnly` for the ones on offer. */
  async function listAdminTestPrices(options: { activeOnly?: boolean } = {}): Promise<PlanPrice[]> {
    const rows = await queryRows(
      `select * from public.plan_prices where admin_only and ($1::boolean is false or active) order by active desc, created_at desc limit 40`,
      [Boolean(options.activeOnly)],
    )
    return rows.map(mapPlanPrice)
  }

  async function listPriceHistory(limit = 40): Promise<PlanPrice[]> {
    const rows = await queryRows(
      `select * from public.plan_prices order by plan_code asc, billing_interval asc, created_at desc limit $1::int`,
      [limit],
    )
    return rows.map(mapPlanPrice)
  }

  /**
   * The active price for a plan and interval. An admin-only test price is returned only with `includeAdminOnly`, which
   * the server sets for a signed-in platform administrator (owner 2 Dec); anyone else never gets one.
   */
  async function getActivePrice(plan: PaidPlanCode, interval: BillingInterval, options: { includeAdminOnly?: boolean } = {}): Promise<PlanPrice | null> {
    const rows = await queryRows(
      `select * from public.plan_prices
       where plan_code = $1::text and billing_interval = $2::text and active and ($3::boolean or not admin_only)
       order by admin_only asc
       limit 1`,
      [plan, interval, Boolean(options.includeAdminOnly)],
    )
    const price = rows[0] ? mapPlanPrice(rows[0]) : null
    return price && (!price.adminOnly || options.includeAdminOnly) ? price : null
  }

  async function markPlanCreated(priceId: string, planId: string, environment: CashfreeMode) {
    await queryRows(
      `update public.plan_prices
       set provider_plan_id = $2::text, provider_environment = $3::text, updated_at = now()
       where id = $1::uuid`,
      [priceId, planId, environment],
    )
  }

  async function getSubjectBilling(subject: BillingSubject, now: Date = new Date()): Promise<SubjectBilling> {
    const { column, id } = subjectColumns(subject)
    const [accessRows, pendingRows, paymentRows, trialRows] = await Promise.all([
      queryRows(
        `select * from public.account_subscriptions
         where ${column} = $1::uuid
         order by
           case when status in ('trialing', 'active', 'past_due')
                 and (current_period_ends_at is null or current_period_ends_at > $2::timestamptz) then 0 else 1 end,
           case status when 'active' then 0 when 'trialing' then 1 when 'past_due' then 2 else 3 end,
           updated_at desc, id desc
         limit 1`,
        [id, now.toISOString()],
      ),
      queryRows(
        `select * from public.subscription_checkouts
         where ${column} = $1::uuid
           and (status in ('created', 'pending_approval', 'failed')
             -- Owner (31 Dec): a new payment method set aside because the earlier payment went through (billing page notice).
             or (status = 'replaced' and activated_at is null and replaces_checkout_id is not null))
           and created_at > $2::timestamptz - interval '7 days'
         order by created_at desc
         limit 1`,
        [id, now.toISOString()],
      ),
      queryRows(
        `select * from public.subscription_payments
         where ${column} = $1::uuid
           and (payment_type = 'CHARGE' or amount_minor > 0)
         order by coalesce(paid_at, created_at) desc, id desc
         limit $2::int`,
        [id, SUBJECT_PAYMENTS_LIMIT],
      ),
      queryRows(`select * from public.plan_trials where ${column} = $1::uuid limit 1`, [id]),
    ])
    const access = accessRows[0] ? mapAccess(accessRows[0]) : null
    const end = access?.periodEndsAt ? Date.parse(access.periodEndsAt) : null
    const accessIsCurrent = Boolean(access
      && ['trialing', 'active', 'past_due'].includes(access.status)
      && (end === null || end > now.getTime()))
    let checkout: CheckoutRecord | null = null
    if (access?.billingProvider === 'cashfree' && access.providerSubscriptionId) {
      const rows = await queryRows(
        `select * from public.subscription_checkouts where provider = 'cashfree' and provider_subscription_id = $1::text limit 1`,
        [access.providerSubscriptionId],
      )
      checkout = rows[0] ? mapCheckout(rows[0]) : null
    }
    let pendingCheckout = pendingRows[0] ? mapCheckout(pendingRows[0]) : null
    // A failed attempt only matters until something newer succeeds.
    if (pendingCheckout && checkout && Date.parse(checkout.createdAt) > Date.parse(pendingCheckout.createdAt)) pendingCheckout = null
    // Plan coupons, Part B: how many payments of a 'merchant' mandate are behind it (discounted payments left).
    const paidCycles = checkout?.chargeMode === 'merchant' ? await countPaidCycles(checkout.id) : undefined
    return {
      access, accessIsCurrent, checkout, pendingCheckout, payments: paymentRows.map(mapPayment), trial: trialRows[0] ? mapTrial(trialRows[0]) : null,
      ...(paidCycles === undefined ? {} : { paidCycles }),
    }
  }

  /**
   * Every free trial, running first, with the access row it granted; an auto-pay trial also with its checkout, its
   * first charge and (when paused) the pause time. `terms` keeps only one trial type.
   */
  async function listTrialsForAdmin(limit = 200, options: { terms?: TrialTerms | null } = {}): Promise<AdminTrialRow[]> {
    const terms = options.terms === 'mandate' || options.terms === 'no_payment' ? options.terms : null
    const rows = await queryRows(
      `select trial.*,
         coalesce(profile.full_name, company.name, 'Unknown') as subject_name,
         case when access.id is null then null else to_jsonb(access.*) end as access_row,
         case when checkout.id is null then null else to_jsonb(checkout.*) end as checkout_row,
         case when charge.id is null then null else to_jsonb(charge.*) end as charge_row,
         paused.created_at as paused_at
       from public.plan_trials trial
       left join public.profiles profile on profile.id = trial.profile_id
       left join public.companies company on company.id = trial.company_id
       left join public.subscription_checkouts checkout
         on trial.terms = 'mandate'
        and checkout.id = trial.checkout_id
       left join public.account_subscriptions access
         on access.billing_provider = case when trial.terms = 'mandate' then 'cashfree' else 'trial' end
        and access.provider_subscription_id = case when trial.terms = 'mandate' then checkout.provider_subscription_id else 'trial_' || trial.id::text end
       left join lateral (
         select payment.* from public.subscription_payments payment
         where payment.checkout_id = checkout.id
           and payment.payment_type = 'CHARGE'
           and coalesce(payment.raw_status, '') <> 'DUPLICATE_CYCLE'
           and coalesce(payment.paid_at, payment.created_at) > trial.started_at
         order by (payment.status = 'success') desc,
           case when payment.status = 'success' then coalesce(payment.paid_at, payment.created_at) end asc,
           coalesce(payment.paid_at, payment.created_at) desc
         limit 1
       ) charge on checkout.id is not null
       left join lateral (
         select event.created_at from public.payment_audit_events event
         where event.subject_type = 'subscription_checkout'
           and event.subject_id = checkout.id::text
           and event.action = 'mandate_paused'
         order by event.created_at desc
         limit 1
       ) paused on checkout.status = 'paused'
       where ($2::text is null or trial.terms = $2::text)
       order by (trial.ended_at is null and trial.ends_at > now()) desc, trial.ends_at asc
       limit $1::int`,
      [Math.min(Math.max(limit, 1), 500), terms],
    )
    return rows.map((row) => {
      const trial = mapTrial(row)
      const accessRow = row.access_row && typeof row.access_row === 'object' ? row.access_row as Row : null
      const checkoutRow = row.checkout_row && typeof row.checkout_row === 'object' ? row.checkout_row as Row : null
      const chargeRow = row.charge_row && typeof row.charge_row === 'object' ? row.charge_row as Row : null
      return {
        trial,
        access: accessRow ? mapAccess(accessRow) : null,
        subjectName: String(row.subject_name),
        subjectHref: trial.subject.kind === 'profile' ? `/admin/users/${trial.subject.profileId}` : '/admin/organizations',
        checkout: checkoutRow ? mapCheckout(checkoutRow) : null,
        firstCharge: chargeRow ? mapPayment(chargeRow) : null,
        pausedAt: isoOrNull(row.paused_at),
      }
    })
  }

  /** Open trials that still need closing or a reminder: ended, or ending within `withinDays`. */
  async function listOpenTrials(now: Date, withinDays: number, limit = 200): Promise<TrialRecord[]> {
    const rows = await queryRows(
      `select * from public.plan_trials
       where ended_at is null
         and ends_at <= $1::timestamptz + ($2::int * interval '1 day')
       order by ends_at asc
       limit $3::int`,
      [now.toISOString(), withinDays, Math.min(Math.max(limit, 1), 500)],
    )
    return rows.map(mapTrial)
  }

  /** Who gets a trial reminder: the member, or the organization's owner and administrators. */
  async function listTrialRecipients(subject: BillingSubject): Promise<Array<{ profileId: string; email: string | null }>> {
    const rows = subject.kind === 'profile'
      ? await queryRows(`select id as profile_id, null::text as email from public.profiles where id = $1::uuid`, [subject.profileId])
      : await queryRows(
        `select cm.user_id as profile_id, null::text as email
         from public.company_members cm
         where cm.company_id = $1::uuid
           and cm.role::text in ('owner', 'administrator')
           and cm.approved_at is not null`,
        [subject.companyId],
      )
    return rows.map((row) => ({ profileId: String(row.profile_id), email: typeof row.email === 'string' ? row.email : null }))
  }

  /**
   * Idempotent in-app notification (by dedupe key), the same way the feed writes its notices. `details` (auto-pay
   * trials) carries the notice's own words ({ terms: 'mandate', message }); without it the feed shows the old wording.
   */
  async function upsertTrialNotification(input: { recipientId: string; dedupeKey: string; details?: { terms: 'mandate'; message: string } | null }) {
    await queryRows(
      `insert into public.notifications (recipient_id, actor_id, notification_type, dedupe_key, details)
       values ($1::uuid, null, 'plan_trial_ending', $2::text, $3::jsonb)
       on conflict (recipient_id, dedupe_key) where dedupe_key is not null
       do update set created_at = now(), read_at = null, details = excluded.details`,
      [input.recipientId, input.dedupeKey, input.details ? JSON.stringify(input.details) : null],
    )
  }

  async function getAccessById(id: string): Promise<AccessRecord | null> {
    const rows = await queryRows(`select * from public.account_subscriptions where id = $1::uuid limit 1`, [id])
    return rows[0] ? mapAccess(rows[0]) : null
  }

  async function getCheckout(id: string): Promise<CheckoutRecord | null> {
    const rows = await queryRows(`select * from public.subscription_checkouts where id = $1::uuid limit 1`, [id])
    return rows[0] ? mapCheckout(rows[0]) : null
  }

  async function getCheckoutByProviderSubscriptionId(providerSubscriptionId: string): Promise<CheckoutRecord | null> {
    const rows = await queryRows(
      `select * from public.subscription_checkouts where provider = 'cashfree' and provider_subscription_id = $1::text limit 1`,
      [providerSubscriptionId],
    )
    return rows[0] ? mapCheckout(rows[0]) : null
  }

  /** A checkout started moments ago for the same price, to reopen instead of creating a second one. */
  async function findReusableCheckout(subject: BillingSubject, priceId: string, environment: CashfreeMode, since: Date): Promise<CheckoutRecord | null> {
    const { column, id } = subjectColumns(subject)
    const rows = await queryRows(
      `select * from public.subscription_checkouts
       where ${column} = $1::uuid and plan_price_id = $2::uuid and provider_environment = $3::text
         and status = 'created' and subscription_session_id is not null and created_at > $4::timestamptz
       order by created_at desc
       limit 1`,
      [id, priceId, environment, since.toISOString()],
    )
    return rows[0] ? mapCheckout(rows[0]) : null
  }

  /** Mandates whose state we should re-read from Cashfree (missed webhooks, closed tabs). */
  async function listCheckoutsToReconcile(now: Date, limit = 50): Promise<CheckoutRecord[]> {
    const rows = await queryRows(
      `select * from public.subscription_checkouts
       where (
           status in ('created', 'pending_approval')
           and created_at > $1::timestamptz - interval '7 days'
           and (last_checked_at is null or last_checked_at < $1::timestamptz - interval '30 minutes')
         ) or (
           status in ('active', 'on_hold', 'paused')
           and (last_checked_at is null or last_checked_at < $1::timestamptz - interval '20 hours')
         ) or (
           status = 'replaced'
           and coalesce(provider_status, '') not in ('CANCELLED', 'CUSTOMER_CANCELLED', 'COMPLETED', 'EXPIRED', 'CARD_EXPIRED')
           and updated_at > $1::timestamptz - interval '60 days'
         )
       order by coalesce(last_checked_at, created_at) asc
       limit $2::int`,
      [now.toISOString(), limit],
    )
    return rows.map(mapCheckout)
  }

  /**
   * Founding Member review (1 Jan 2027): members whose Founding Member (lifetime) plan is current and who still have an
   * open mandate (any open status, any age). The billing job closes and cancels those mandates.
   */
  async function listLifetimeMembersWithOpenMandates(now: Date, limit = 50): Promise<BillingSubject[]> {
    const rows = await queryRows(
      `select distinct checkout.profile_id
       from public.subscription_checkouts checkout
       join public.account_subscriptions lifetime
         on lifetime.profile_id = checkout.profile_id
        and lifetime.billing_provider = '${LIFETIME_BILLING_PROVIDER}'
        and lifetime.status in ('trialing', 'active', 'past_due')
        and (lifetime.current_period_ends_at is null or lifetime.current_period_ends_at > $1::timestamptz)
       where checkout.profile_id is not null
         and checkout.status = any($2::text[])
       limit $3::int`,
      [now.toISOString(), [...OPEN_CHECKOUT_STATUSES], limit],
    )
    return rows.map((row) => ({ kind: 'profile' as const, profileId: String(row.profile_id) }))
  }

  /**
   * Charges the billing job raises: active mandates whose next renewal is due within `horizonHours`. With
   * `merchantOnly` (Plan coupons Part B, the normal case) only 'merchant' checkouts (1–99% coupons) are listed, so a
   * mandate Cashfree charges by itself is never charged by the app. Without it (global charge mode = merchant) every
   * mandate is listed, as before.
   */
  async function listChargesDue(now: Date, horizonHours: number, limit = 50, options: { merchantOnly?: boolean } = {}) {
    const rows = await queryRows(
      `select checkout.*,
         (select count(*) from public.subscription_payments p
          where p.checkout_id = checkout.id and p.payment_type = 'CHARGE' and p.status = 'success'
            and coalesce(p.raw_status, '') <> 'DUPLICATE_CYCLE')::int as paid_cycles
       from public.subscription_checkouts checkout
       where checkout.status in ('active', 'on_hold')
         and checkout.next_charge_at is not null
         and checkout.next_charge_at <= $1::timestamptz + ($2::int * interval '1 hour')
         and checkout.next_charge_at > $1::timestamptz - interval '3 days'
         and (not $4::boolean or checkout.charge_mode = 'merchant')
       order by checkout.next_charge_at asc
       limit $3::int`,
      [now.toISOString(), horizonHours, limit, Boolean(options.merchantOnly)],
    )
    return rows.map((row) => ({ checkout: mapCheckout(row), paidCycles: Number(row.paid_cycles ?? 0) }))
  }

  /**
   * Part B: charges the app raised on 'merchant' mandates whose advance-notice email has not gone out yet, while the
   * charge is still ahead (a raise that failed, or is still being raised, waits).
   */
  async function listChargeNoticesDue(now: Date, limit = 50): Promise<Array<{ checkout: CheckoutRecord; payment: PaymentRecord }>> {
    const rows = await queryRows(
      `select checkout.*, to_jsonb(payment.*) as payment_row
       from public.subscription_payments payment
       join public.subscription_checkouts checkout on checkout.id = payment.checkout_id
       where checkout.charge_mode = 'merchant'
         and checkout.status in ('active', 'on_hold')
         and payment.payment_type = 'CHARGE'
         and payment.status = 'pending'
         and payment.notice_sent_at is null
         and coalesce(payment.raw_status, '') not in ('RAISING', 'RAISE_ERROR')
         and payment.scheduled_for > $1::timestamptz
       order by payment.scheduled_for asc
       limit $2::int`,
      [now.toISOString(), Math.min(Math.max(limit, 1), 200)],
    )
    return rows.map((row) => ({ checkout: mapCheckout(row), payment: mapPayment(row.payment_row as Row) }))
  }

  /**
   * Round 2 live test (6 Dec): charges the app reserved but never got to Cashfree (still being raised, or refused), on a
   * mandate that has since closed (auto-renew turned off, cancelled, replaced, ended). The billing job closes each one as
   * cancelled, not charged, so it is never raised again. A raise still in flight (RAISING for under an hour) is left
   * alone. Charges Cashfree did take keep following Cashfree's own status.
   */
  async function listStrandedCharges(now: Date, limit = 50): Promise<PaymentRecord[]> {
    const rows = await queryRows(
      `select payment.*
       from public.subscription_payments payment
       join public.subscription_checkouts checkout on checkout.id = payment.checkout_id
       where payment.payment_type = 'CHARGE'
         and payment.status = 'pending'
         and payment.cf_payment_id is null
         and (payment.raw_status = 'RAISE_ERROR'
           or (payment.raw_status = 'RAISING' and payment.updated_at < $1::timestamptz - interval '1 hour'))
         and checkout.status not in ('created', 'pending_approval', 'active', 'on_hold', 'paused')
       order by payment.created_at asc
       limit $2::int`,
      [now.toISOString(), Math.min(Math.max(limit, 1), 200)],
    )
    return rows.map(mapPayment)
  }

  /**
   * Live Cashfree test (Dec): charges the app raised at Cashfree on this mandate that are still pending here: not taken,
   * not refused or still being raised (RAISE_ERROR / RAISING, which listStrandedCharges handles), with a debit date.
   * Turning auto-renew off cancels each one at Cashfree. With `merchantOnly` (the default; the service passes the
   * billing job's own rule, as for listChargesDue) only a 'merchant' mandate's; without it (global merchant charge mode,
   * where the job raises every mandate's renewals) any mandate's.
   */
  async function listRaisedPendingCharges(checkoutId: string, options: { merchantOnly?: boolean; limit?: number } = {}): Promise<PaymentRecord[]> {
    const rows = await queryRows(
      `select payment.*
       from public.subscription_payments payment
       join public.subscription_checkouts checkout on checkout.id = payment.checkout_id
       where payment.checkout_id = $1::uuid
         and (not $3::boolean or checkout.charge_mode = 'merchant')
         and payment.payment_type = 'CHARGE'
         and payment.status = 'pending'
         and coalesce(payment.raw_status, '') not in ('RAISING', 'RAISE_ERROR')
         and payment.scheduled_for is not null
       order by payment.scheduled_for asc
       limit $2::int`,
      [checkoutId, Math.min(Math.max(options.limit ?? 50, 1), 200), options.merchantOnly ?? true],
    )
    return rows.map(mapPayment)
  }

  /**
   * Live Cashfree test (Dec): the same raised, still-pending charges on mandates that have since closed (cancelled,
   * ended, replaced) whose debit date is still ahead. The billing job asks Cashfree to cancel each one again (a cancel
   * that failed or was refused when auto-renew was turned off, or a mandate closed another way). `merchantOnly` as in
   * listRaisedPendingCharges (the default: 'merchant' mandates only).
   */
  async function listRaisedChargesOnClosedMandates(now: Date, limit = 50, options: { merchantOnly?: boolean } = {}): Promise<Array<{ checkout: CheckoutRecord; payment: PaymentRecord }>> {
    const rows = await queryRows(
      `select checkout.*, to_jsonb(payment.*) as payment_row
       from public.subscription_payments payment
       join public.subscription_checkouts checkout on checkout.id = payment.checkout_id
       where (not $3::boolean or checkout.charge_mode = 'merchant')
         and checkout.status in ('cancelled', 'ended', 'replaced')
         and payment.payment_type = 'CHARGE'
         and payment.status = 'pending'
         and coalesce(payment.raw_status, '') not in ('RAISING', 'RAISE_ERROR')
         and payment.scheduled_for > $1::timestamptz
       order by payment.scheduled_for asc
       limit $2::int`,
      [now.toISOString(), Math.min(Math.max(limit, 1), 200), options.merchantOnly ?? true],
    )
    return rows.map((row) => ({ checkout: mapCheckout(row), payment: mapPayment(row.payment_row as Row) }))
  }

  /**
   * Owner (7 Dec): approved mandates whose "auto-pay is set up" email has not gone out yet (setup_email_sent_at,
   * migration 0119), with the first charge the job raised (Part B) and the first payment Cashfree already took. Only
   * mandates approved in the last 7 days: an older one is never told late.
   */
  async function listSetupEmailsDue(now: Date, limit = 50): Promise<Array<{ checkout: CheckoutRecord; firstScheduledFor: string | null; firstPaidAt: string | null; firstChargeSent: boolean }>> {
    const rows = await queryRows(
      `select checkout.*,
         -- Owner (31 Dec): a plain purchase created with a first charge date (and so with the ₹1 check).
         exists (select 1 from public.payment_audit_events created
           where created.subject_type = 'subscription_checkout' and created.subject_id = checkout.id::text
             and created.action = 'checkout_created' and created.details ? '${FIRST_CHARGE_SENT_DETAIL}') as first_charge_sent,
         (select min(charge.scheduled_for) from public.subscription_payments charge
           where charge.checkout_id = checkout.id and charge.payment_type = 'CHARGE' and charge.status = 'pending') as first_scheduled_for,
         (select min(coalesce(paid.paid_at, paid.created_at)) from public.subscription_payments paid
           where paid.checkout_id = checkout.id and paid.payment_type = 'CHARGE' and paid.status = 'success') as first_paid_at
       from public.subscription_checkouts checkout
       where checkout.status in ('active', 'on_hold')
         and checkout.activated_at is not null
         and checkout.setup_email_sent_at is null
         and checkout.activated_at > $1::timestamptz - interval '7 days'
       order by checkout.activated_at asc
       limit $2::int`,
      [now.toISOString(), Math.min(Math.max(limit, 1), 200)],
    )
    return rows.map((row) => ({ checkout: mapCheckout(row), firstScheduledFor: isoOrNull(row.first_scheduled_for), firstPaidAt: isoOrNull(row.first_paid_at), firstChargeSent: row.first_charge_sent === true }))
  }

  /** The "auto-pay is set up" email for this mandate went out (once: a second call changes nothing). */
  async function markSetupEmailSent(checkoutId: string, at: Date) {
    const rows = await queryRows(
      `update public.subscription_checkouts set setup_email_sent_at = $2::timestamptz, updated_at = now()
       where id = $1::uuid and setup_email_sent_at is null
       returning id`,
      [checkoutId, at.toISOString()],
    )
    return rows.length > 0
  }

  /** Part B: the advance notice for this charge went out (once: a second call changes nothing). */
  async function markChargeNoticeSent(paymentId: string, at: Date) {
    const rows = await queryRows(
      `update public.subscription_payments set notice_sent_at = $2::timestamptz, updated_at = now()
       where id = $1::uuid and notice_sent_at is null
       returning id`,
      [paymentId, at.toISOString()],
    )
    return rows.length > 0
  }

  /**
   * Part B: who gets a charge's advance notice: the member, or the organization's approved owner and administrators,
   * each at their first verified sign-in email. Never logged.
   */
  async function listChargeNoticeRecipients(subject: BillingSubject): Promise<Array<{ profileId: string; email: string | null }>> {
    const emailOf = `(select lower(account.email) from public.identity_accounts account
        where account.profile_id = recipient.profile_id and account.email_verified = true and account.email is not null
        order by account.created_at asc, account.id asc limit 1)`
    const rows = subject.kind === 'profile'
      ? await queryRows(`select recipient.profile_id, ${emailOf} as email from (select id as profile_id from public.profiles where id = $1::uuid) recipient`, [subject.profileId])
      : await queryRows(
        `select recipient.profile_id, ${emailOf} as email
         from (
           select cm.user_id as profile_id from public.company_members cm
           where cm.company_id = $1::uuid and cm.role::text in ('owner', 'administrator') and cm.approved_at is not null
         ) recipient`,
        [subject.companyId],
      )
    return rows.map((row) => ({ profileId: String(row.profile_id), email: typeof row.email === 'string' ? row.email : null }))
  }

  /** Successful charges of one mandate (Part B: how many discounted payments are behind it). */
  async function countPaidCycles(checkoutId: string) {
    const rows = await queryRows(
      `select count(*)::int as paid from public.subscription_payments
       where checkout_id = $1::uuid and payment_type = 'CHARGE' and status = 'success'
         and coalesce(raw_status, '') <> 'DUPLICATE_CYCLE'`,
      [checkoutId],
    )
    return Number(rows[0]?.paid ?? 0)
  }

  async function listSubscriptionsForAdmin(options: { status?: string | null; limit?: number } = {}): Promise<AdminSubscriptionRow[]> {
    const status = options.status && ['active', 'past_due', 'cancelled', 'expired', 'trialing', 'pending'].includes(options.status) ? options.status : null
    const rows = await queryRows(
      `select subscription.*,
         coalesce(profile.full_name, company.name, 'Unknown') as subject_name,
         profile.slug as profile_slug,
         company.slug as company_slug,
         case when checkout.id is null then null else to_jsonb(checkout.*) end as checkout_row,
         (subscription.status in ('trialing', 'active', 'past_due')
           and (subscription.current_period_ends_at is null or subscription.current_period_ends_at > now())) as is_current
       from public.account_subscriptions subscription
       left join public.profiles profile on profile.id = subscription.profile_id
       left join public.companies company on company.id = subscription.company_id
       left join public.subscription_checkouts checkout
         on subscription.billing_provider = 'cashfree'
        and checkout.provider = 'cashfree'
        and checkout.provider_subscription_id = subscription.provider_subscription_id
       where ($1::text is null or subscription.status = $1::text)
       order by
         case subscription.status when 'past_due' then 0 when 'active' then 1 when 'trialing' then 2 else 3 end,
         subscription.updated_at desc
       limit $2::int`,
      [status, Math.min(Math.max(options.limit ?? 100, 1), 200)],
    )
    return rows.map((row) => {
      const checkoutRow = row.checkout_row && typeof row.checkout_row === 'object' ? row.checkout_row as Row : null
      const access = mapAccess(row)
      return {
        access,
        current: Boolean(row.is_current),
        subjectName: String(row.subject_name),
        subjectHref: access.subject.kind === 'profile'
          ? `/admin/users/${access.subject.profileId}`
          : `/admin/organizations`,
        checkout: checkoutRow ? mapCheckout(checkoutRow) : null,
      }
    })
  }

  async function listRecentPaymentsForAdmin(limit = 50): Promise<AdminPaymentRow[]> {
    const rows = await queryRows(
      `select payment.*, checkout.plan_code, checkout.billing_interval,
         coalesce(profile.full_name, company.name, 'Unknown') as subject_name
       from public.subscription_payments payment
       join public.subscription_checkouts checkout on checkout.id = payment.checkout_id
       left join public.profiles profile on profile.id = payment.profile_id
       left join public.companies company on company.id = payment.company_id
       where payment.payment_type = 'CHARGE' or payment.amount_minor > 0
       order by coalesce(payment.paid_at, payment.created_at) desc
       limit $1::int`,
      [Math.min(Math.max(limit, 1), 200)],
    )
    return rows.map((row) => ({
      ...mapPayment(row),
      subjectName: String(row.subject_name),
      planCode: row.plan_code === 'organization_pro' ? 'organization_pro' : 'creator_pro',
      interval: isBillingInterval(row.billing_interval) ? row.billing_interval : 'month',
    }))
  }

  return {
    listActivePrices,
    listAdminTestPrices,
    listPriceHistory,
    getActivePrice,
    markPlanCreated,
    getSubjectBilling,
    getAccessById,
    getCheckout,
    getCheckoutByProviderSubscriptionId,
    findReusableCheckout,
    listCheckoutsToReconcile,
    listLifetimeMembersWithOpenMandates,
    listChargesDue,
    listChargeNoticesDue,
    listStrandedCharges,
    listRaisedPendingCharges,
    listRaisedChargesOnClosedMandates,
    markChargeNoticeSent,
    listSetupEmailsDue,
    markSetupEmailSent,
    listChargeNoticeRecipients,
    countPaidCycles,
    listSubscriptionsForAdmin,
    listRecentPaymentsForAdmin,
    listTrialsForAdmin,
    listOpenTrials,
    listTrialRecipients,
    upsertTrialNotification,
  }
}

export type SubscriptionRepository = ReturnType<typeof createSubscriptionRepository>

export const subscriptionRepository = createSubscriptionRepository()

/**
 * New price for a plan and interval (admin). Prices are immutable: the current active
 * row is deactivated and a new one inserted, so existing subscribers keep their price.
 */
export async function replacePlanPrice(tx: DatabaseQueryClient, input: {
  plan: PaidPlanCode
  interval: BillingInterval
  amountMinor: number
  adminId: string
}): Promise<PlanPrice> {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < 100 || input.amountMinor > 100000000) throw new PlanPriceError('price_invalid')
  // The daily interval is for admin-only test prices only (createAdminTestPrice); a member price never uses it.
  if (!isPublicBillingInterval(input.interval)) throw new PlanPriceError('price_invalid')
  await tx.query(`select pg_advisory_xact_lock(hashtextextended($1::text, 0))`, [`plan_price:${input.plan}:${input.interval}`])
  const current = await tx.query<Row>(
    `select * from public.plan_prices where plan_code = $1::text and billing_interval = $2::text and active and not admin_only for update`,
    [input.plan, input.interval],
  )
  const previous = current.rows[0] ? mapPlanPrice(current.rows[0]) : null
  if (previous && previous.amountMinor === input.amountMinor) throw new PlanPriceError('price_unchanged')
  if (previous) {
    await tx.query(`update public.plan_prices set active = false, updated_at = now() where id = $1::uuid`, [previous.id])
  }
  const inserted = await tx.query<Row>(
    `insert into public.plan_prices (plan_code, billing_interval, amount_minor, currency, active, provider, created_by)
     values ($1::text, $2::text, $3::bigint, 'INR', true, 'cashfree', $4::uuid)
     returning *`,
    [input.plan, input.interval, input.amountMinor, input.adminId],
  )
  const price = mapPlanPrice(inserted.rows[0]!)
  await recordPaymentAudit(tx, {
    actorType: 'admin',
    actorProfileId: input.adminId,
    subjectType: 'plan_price',
    subjectId: price.id,
    action: 'price_changed',
    amountMinor: price.amountMinor,
    currency: 'INR',
    details: { plan: input.plan, interval: input.interval, previousPriceId: previous?.id ?? null, previousAmountMinor: previous?.amountMinor ?? null },
  })
  return price
}

/** Owner (2 Dec): an admin-only test price is at least ₹10 (and at most the normal ceiling). */
export const ADMIN_TEST_PRICE_MIN_MINOR = 1000

/**
 * Owner (2 Dec), for a supervised live test of Plan coupons Part B: a new admin-only TEST price, charged every day
 * (the only interval it may use, and the only kind of price that may use it). It replaces the plan's current test
 * price, if any. Members never see or get it: listActivePrices leaves it out, and only a platform administrator's
 * checkout can use it (subscription-service.ts).
 */
export async function createAdminTestPrice(tx: DatabaseQueryClient, input: { plan: PaidPlanCode; amountMinor: number; adminId: string }): Promise<PlanPrice> {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < ADMIN_TEST_PRICE_MIN_MINOR || input.amountMinor > 100000000) throw new PlanPriceError('price_invalid')
  await tx.query(`select pg_advisory_xact_lock(hashtextextended($1::text, 0))`, [`plan_price:${input.plan}:day`])
  const previous = await tx.query<Row>(
    `update public.plan_prices set active = false, updated_at = now()
     where plan_code = $1::text and billing_interval = 'day' and admin_only and active
     returning id`,
    [input.plan],
  )
  const inserted = await tx.query<Row>(
    `insert into public.plan_prices (plan_code, billing_interval, amount_minor, currency, active, provider, created_by, admin_only)
     values ($1::text, 'day', $2::bigint, 'INR', true, 'cashfree', $3::uuid, true)
     returning *`,
    [input.plan, input.amountMinor, input.adminId],
  )
  const price = mapPlanPrice(inserted.rows[0]!)
  await recordPaymentAudit(tx, {
    actorType: 'admin',
    actorProfileId: input.adminId,
    subjectType: 'plan_price',
    subjectId: price.id,
    action: 'test_price_created',
    amountMinor: price.amountMinor,
    currency: 'INR',
    details: { plan: input.plan, interval: 'day', adminOnly: true, replacedPriceId: previous.rows[0]?.id ?? null },
  })
  return price
}

/** Owner (2 Dec): switch an admin-only test price off (existing test mandates keep their row). Never touches a member price. */
export async function deactivateAdminTestPrice(tx: DatabaseQueryClient, input: { priceId: string; adminId: string }): Promise<PlanPrice | null> {
  const rows = await tx.query<Row>(
    `update public.plan_prices set active = false, updated_at = now()
     where id = $1::uuid and admin_only and active
     returning *`,
    [input.priceId],
  )
  if (!rows.rows[0]) return null
  const price = mapPlanPrice(rows.rows[0])
  await recordPaymentAudit(tx, {
    actorType: 'admin',
    actorProfileId: input.adminId,
    subjectType: 'plan_price',
    subjectId: price.id,
    action: 'test_price_switched_off',
    amountMinor: price.amountMinor,
    currency: 'INR',
    details: { plan: price.planCode, interval: price.interval, adminOnly: true },
  })
  return price
}

/**
 * Admin: stop a plan that has no Cashfree mandate (given by the team). Ends access now,
 * or at the end of its period when it has one.
 */
export async function endManualSubscription(tx: DatabaseQueryClient, input: { accessId: string; adminId: string; endNow: boolean; now: Date }) {
  const result = await tx.query<Row>(`select * from public.account_subscriptions where id = $1::uuid for update`, [input.accessId])
  const row = result.rows[0]
  if (!row) return null
  const access = mapAccess(row)
  const endNow = input.endNow || !access.periodEndsAt
  const updated = await tx.query<Row>(
    `update public.account_subscriptions
     set cancel_at_period_end = true,
         status = case when $2::boolean then 'cancelled' else status end,
         current_period_ends_at = case when $2::boolean then $3::timestamptz else current_period_ends_at end,
         updated_at = now()
     where id = $1::uuid
     returning *`,
    [access.id, endNow, input.now.toISOString()],
  )
  const next = mapAccess(updated.rows[0]!)
  await recordPaymentAudit(tx, {
    actorType: 'admin',
    actorProfileId: input.adminId,
    subjectType: 'account_subscription',
    subjectId: access.id,
    action: endNow ? 'access_ended' : 'auto_renew_cancelled',
    fromStatus: access.status,
    toStatus: next.status,
    provider: access.billingProvider,
    details: {
      ...(access.subject.kind === 'profile' ? { profileId: access.subject.profileId } : { companyId: access.subject.companyId }),
      plan: access.planCode,
      periodEndsAt: next.periodEndsAt,
      reason: 'admin_cancelled',
    },
  })
  return next
}
