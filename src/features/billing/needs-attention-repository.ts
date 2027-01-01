import type { QueryResultRow } from 'pg'
import { query as databaseQuery, type DatabaseQueryClient } from '@/lib/db/client'
import { recordPaymentAudit } from '@/features/payments/audit'
import {
  AMOUNT_MISMATCH_ACTION,
  FIRST_CHARGE_MOVED_ACTION,
  FIRST_CHARGE_SENT_DETAIL,
  FOUNDING_ORDER_WAITING_MINUTES,
  kindOfKey,
  LATE_PAYMENT_DAYS,
  LIFETIME_MANDATE_ACTIONS,
  NEEDS_ATTENTION_CHECKED_ACTION,
  NEEDS_ATTENTION_SUBJECT_TYPE,
  needsAttentionItems,
  REFUND_REVIEW_ACTIONS,
  SET_ASIDE_CANCEL_FAILED_ACTION,
  splitChecked,
  type CheckedMark,
  type NeedsAttentionCandidates,
  type NeedsAttentionItem,
} from './needs-attention'
import { listLifetimeOrdersWaitingTooLong } from './founding-member-repository'
import { mapCheckout, mapPayment } from './subscription-store'
import { DUPLICATE_CYCLE_RAW_STATUS, LIFETIME_PLAN_MANDATE_CLOSED } from './subscription-types'

/**
 * Admin › Billing › "Needs attention" (owner, 31 Dec): reads the candidates for each case (needs-attention.ts has the
 * rules) and the "Mark as checked" marks (and, Founding Member review, paid Founding Member orders still waiting for access). Every statement here is a SELECT, except recordNeedsAttentionChecked, which
 * only inserts its own payment_audit_events row: no billing table is ever updated or inserted into.
 */

type Row = QueryResultRow & Record<string, unknown>
type Query = (text: string, values?: readonly unknown[]) => Promise<Row[]>

const UUID = `'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'`
const SUBJECT_NAME = `coalesce(profile.full_name, company.name, 'Unknown') as subject_name`
const SUBJECT_JOINS = `left join public.profiles profile on profile.id = checkout.profile_id
       left join public.companies company on company.id = checkout.company_id`
/** A successful charge that counts (a second payment of the same cycle never does). */
const COUNTED_SUCCESS = `paid.payment_type = 'CHARGE' and paid.status = 'success' and coalesce(paid.raw_status, '') <> '${DUPLICATE_CYCLE_RAW_STATUS}'`
const CANDIDATE_LIMIT = 200
const EVENT_LIMIT = 1000

function iso(value: unknown) {
  const date = value instanceof Date ? value : typeof value === 'string' ? new Date(value) : null
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : null
}

function textOrNull(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : null
}

function objectRow(value: unknown) {
  return value && typeof value === 'object' ? value as Row : null
}

function details(row: Row) {
  return (objectRow(row.details) ?? {}) as Record<string, unknown>
}

export function createNeedsAttentionRepository(input: { query?: Query } = {}) {
  const queryRows: Query = input.query ?? ((text, values) => databaseQuery<Row>(text, values))

  /** The audit rows the list reads (one scan), with their mandate and, when named, their payment. */
  async function auditEvents() {
    return queryRows(
      `select event.id::text as event_id, event.action, event.created_at as event_at, event.details,
         to_jsonb(checkout.*) as checkout_row,
         case when payment.id is null then null else to_jsonb(payment.*) end as payment_row,
         ${SUBJECT_NAME}
       from public.payment_audit_events event
       join public.subscription_checkouts checkout
         on checkout.id = case when event.subject_id ~ ${UUID} then event.subject_id::uuid end
       left join public.subscription_payments payment
         on payment.id = case when (event.details ->> 'paymentId') ~ ${UUID} then (event.details ->> 'paymentId')::uuid end
       ${SUBJECT_JOINS}
       where event.subject_type = 'subscription_checkout'
         and event.action = any($1::text[])
       order by event.created_at desc
       limit $2::int`,
      [[SET_ASIDE_CANCEL_FAILED_ACTION, ...REFUND_REVIEW_ACTIONS, FIRST_CHARGE_MOVED_ACTION, AMOUNT_MISMATCH_ACTION, ...LIFETIME_MANDATE_ACTIONS], EVENT_LIMIT],
    )
  }

  /** Approved auto-pays (active or on hold) whose payment was due more than the shortest allowance ago. */
  async function latePaymentRows(now: Date) {
    return queryRows(
      `select to_jsonb(checkout.*) as checkout_row, ${SUBJECT_NAME},
         exists (
           select 1 from public.subscription_payments paid
           where paid.checkout_id = checkout.id and ${COUNTED_SUCCESS} and paid.period_end > due.due_at
         ) as due_covered,
         exists (select 1 from public.subscription_payments paid where paid.checkout_id = checkout.id and ${COUNTED_SUCCESS}) as ever_paid,
         latest.status as latest_status,
         coalesce(latest.paid_at, latest.created_at) as latest_at
       from public.subscription_checkouts checkout
       cross join lateral (select least(checkout.next_charge_at, checkout.paid_through_at) as due_at) due
       left join lateral (
         select attempt.status, attempt.paid_at, attempt.created_at from public.subscription_payments attempt
         where attempt.checkout_id = checkout.id and attempt.payment_type = 'CHARGE'
         order by coalesce(attempt.paid_at, attempt.created_at) desc
         limit 1
       ) latest on true
       ${SUBJECT_JOINS}
       where checkout.status in ('active', 'on_hold')
         and due.due_at is not null
         and due.due_at < $1::timestamptz - ($2::int * interval '1 day')
       order by due.due_at asc
       limit $3::int`,
      [now.toISOString(), LATE_PAYMENT_DAYS, CANDIDATE_LIMIT],
    )
  }

  /** Approved auto-pays Cashfree charges, not charged yet, with the first charge date we sent (or their start date). */
  async function firstChargeRows() {
    return queryRows(
      `select to_jsonb(checkout.*) as checkout_row, ${SUBJECT_NAME}, sent.sent_at
       from public.subscription_checkouts checkout
       left join lateral (
         select created.details ->> '${FIRST_CHARGE_SENT_DETAIL}' as sent_at from public.payment_audit_events created
         where created.subject_type = 'subscription_checkout' and created.subject_id = checkout.id::text
           and created.action = 'checkout_created' and created.details ? '${FIRST_CHARGE_SENT_DETAIL}'
         order by created.created_at asc
         limit 1
       ) sent on true
       ${SUBJECT_JOINS}
       where checkout.status in ('active', 'on_hold')
         and coalesce(checkout.charge_mode, 'auto') <> 'merchant'
         and checkout.next_charge_at is not null
         and (sent.sent_at is not null or checkout.starts_at is not null)
         and not exists (select 1 from public.subscription_payments paid where paid.checkout_id = checkout.id and ${COUNTED_SUCCESS})
       order by checkout.next_charge_at desc
       limit $1::int`,
      [CANDIDATE_LIMIT],
    )
  }

  /** Successful charges below the least their mandate may charge (the plan price, or a coupon's discounted price). */
  async function shortPaymentRows() {
    return queryRows(
      `select to_jsonb(checkout.*) as checkout_row, to_jsonb(paid.*) as payment_row, ${SUBJECT_NAME}
       from public.subscription_payments paid
       join public.subscription_checkouts checkout on checkout.id = paid.checkout_id
       ${SUBJECT_JOINS}
       where ${COUNTED_SUCCESS}
         and paid.amount_minor < case
           when checkout.charge_mode = 'merchant' and checkout.coupon_amount_minor is not null then least(checkout.coupon_amount_minor, checkout.amount_minor)
           else checkout.amount_minor
         end
       order by coalesce(paid.paid_at, paid.created_at) desc
       limit $1::int`,
      [CANDIDATE_LIMIT],
    )
  }

  /**
   * Successful charges taken at or after their mandate was closed (replaced, set aside, cancelled, ended), whatever the
   * audit trail says. The closing time: the mandate's first mandate_replaced / mandate_cancelled / mandate_ended audit
   * row (written whenever its status changes), or its cancelled_at, whichever is earlier.
   */
  async function closedMandateChargeRows() {
    return queryRows(
      `select to_jsonb(checkout.*) as checkout_row, to_jsonb(paid.*) as payment_row, ${SUBJECT_NAME}, closed.closed_at
       from public.subscription_payments paid
       join public.subscription_checkouts checkout on checkout.id = paid.checkout_id
       cross join lateral (
         select least(checkout.cancelled_at, (
           select min(closing.created_at) from public.payment_audit_events closing
           where closing.subject_type = 'subscription_checkout' and closing.subject_id = checkout.id::text
             and closing.action in ('mandate_replaced', 'mandate_cancelled', 'mandate_ended')
         )) as closed_at
       ) closed
       ${SUBJECT_JOINS}
       where paid.payment_type = 'CHARGE' and paid.status = 'success'
         and checkout.status in ('replaced', 'cancelled', 'ended')
         and closed.closed_at is not null
         and coalesce(paid.paid_at, paid.created_at) >= closed.closed_at
       order by coalesce(paid.paid_at, paid.created_at) desc
       limit $1::int`,
      [CANDIDATE_LIMIT],
    )
  }

  /** Founding Member review: paid Founding Member orders still without lifetime access after FOUNDING_ORDER_WAITING_MINUTES. */
  async function foundingOrdersWaiting(now: Date) {
    const client = { query: async (text: string, values?: readonly unknown[]) => ({ rows: await queryRows(text, values) }) } as unknown as Pick<DatabaseQueryClient, 'query'>
    return listLifetimeOrdersWaitingTooLong(client, { now, olderThanMinutes: FOUNDING_ORDER_WAITING_MINUTES, limit: CANDIDATE_LIMIT })
  }

  async function loadCandidates(now: Date): Promise<NeedsAttentionCandidates> {
    const [events, closedCharges, late, firstCharges, shortPayments, waitingOrders] = await Promise.all([
      auditEvents(), closedMandateChargeRows(), latePaymentRows(now), firstChargeRows(), shortPaymentRows(), foundingOrdersWaiting(now),
    ])
    const candidates: NeedsAttentionCandidates = {
      setAsideCancelFailed: [], refundReview: [], closedMandateCharges: [], latePayments: [], firstChargeMoved: [], shortPayments: [],
      lifetimeMandates: [], foundingOrdersWaiting: waitingOrders,
    }
    const lifetimeMandates = new Map<string, NeedsAttentionCandidates['lifetimeMandates'][number]>()

    const cancelFailed = new Map<string, NeedsAttentionCandidates['setAsideCancelFailed'][number]>()
    for (const row of events) {
      const checkoutRow = objectRow(row.checkout_row)
      if (!checkoutRow) continue
      const checkout = mapCheckout(checkoutRow)
      const subjectName = String(row.subject_name)
      const eventAt = iso(row.event_at) ?? new Date(0).toISOString()
      const paymentRow = objectRow(row.payment_row)
      const payment = paymentRow ? mapPayment(paymentRow) : null
      const info = details(row)
      const action = String(row.action)
      if (action === SET_ASIDE_CANCEL_FAILED_ACTION) {
        const seen = cancelFailed.get(checkout.id)
        if (seen) {
          seen.failures += 1
          if (eventAt < seen.firstFailedAt) seen.firstFailedAt = eventAt
        } else {
          cancelFailed.set(checkout.id, { checkout, subjectName, firstFailedAt: eventAt, failures: 1 })
        }
      } else if ((REFUND_REVIEW_ACTIONS as readonly string[]).includes(action)) {
        candidates.refundReview.push({ checkout, subjectName, eventId: String(row.event_id), action, flaggedAt: eventAt, paymentId: textOrNull(info.paymentId), payment })
      } else if (action === FIRST_CHARGE_MOVED_ACTION) {
        candidates.firstChargeMoved.push({
          checkout, subjectName, audited: true, everPaid: false,
          sentAt: iso(info[FIRST_CHARGE_SENT_DETAIL]), cashfreeAt: iso(info.nextScheduleDate),
        })
      } else if ((LIFETIME_MANDATE_ACTIONS as readonly string[]).includes(action)) {
        const seen = lifetimeMandates.get(checkout.id) ?? { checkout, subjectName, triggers: [], closedAt: eventAt, cancelFailures: 0 }
        if (action === LIFETIME_PLAN_MANDATE_CLOSED) {
          const trigger = info.trigger
          if ((trigger === 'approved' || trigger === 'reread' || trigger === 'charged' || trigger === 'lifetime_started') && !seen.triggers.includes(trigger)) seen.triggers.push(trigger)
          if (eventAt < seen.closedAt || !seen.triggers.length) seen.closedAt = eventAt
        } else {
          seen.cancelFailures += 1
        }
        lifetimeMandates.set(checkout.id, seen)
      } else if (action === AMOUNT_MISMATCH_ACTION && payment) {
        const expected = Number(info.expectedAmountMinor)
        candidates.shortPayments.push({ checkout, subjectName, payment, audited: true, expectedMinor: Number.isFinite(expected) && expected > 0 ? expected : null })
      }
    }
    candidates.setAsideCancelFailed.push(...cancelFailed.values())
    // A mandate with only cancel failures (its closing row beyond the scan) still shows, as closed when lifetime started.
    candidates.lifetimeMandates.push(...[...lifetimeMandates.values()].map((entry) => entry.triggers.length ? entry : { ...entry, triggers: ['lifetime_started' as const] }))

    for (const row of closedCharges) {
      const checkoutRow = objectRow(row.checkout_row)
      const paymentRow = objectRow(row.payment_row)
      const closedAt = iso(row.closed_at)
      if (!checkoutRow || !paymentRow || !closedAt) continue
      candidates.closedMandateCharges.push({ checkout: mapCheckout(checkoutRow), payment: mapPayment(paymentRow), subjectName: String(row.subject_name), closedAt })
    }
    for (const row of late) {
      const checkoutRow = objectRow(row.checkout_row)
      if (!checkoutRow) continue
      const status = row.latest_status
      candidates.latePayments.push({
        checkout: mapCheckout(checkoutRow),
        subjectName: String(row.subject_name),
        dueCovered: row.due_covered === true,
        everPaid: row.ever_paid === true,
        latestAttempt: status === 'pending' || status === 'success' || status === 'failed' || status === 'cancelled'
          ? { status, at: iso(row.latest_at) ?? '' }
          : null,
      })
    }
    for (const row of firstCharges) {
      const checkoutRow = objectRow(row.checkout_row)
      if (!checkoutRow) continue
      const checkout = mapCheckout(checkoutRow)
      candidates.firstChargeMoved.push({
        checkout, subjectName: String(row.subject_name), audited: false, everPaid: false,
        sentAt: iso(row.sent_at) ?? checkout.startsAt, cashfreeAt: checkout.nextChargeAt,
      })
    }
    for (const row of shortPayments) {
      const checkoutRow = objectRow(row.checkout_row)
      const paymentRow = objectRow(row.payment_row)
      if (!checkoutRow || !paymentRow) continue
      candidates.shortPayments.push({ checkout: mapCheckout(checkoutRow), payment: mapPayment(paymentRow), subjectName: String(row.subject_name), audited: false, expectedMinor: null })
    }
    return candidates
  }

  /** The "Mark as checked" marks for these keys (the earliest one per key counts), with the administrator's name. */
  async function listCheckedMarks(keys: string[]): Promise<CheckedMark[]> {
    if (!keys.length) return []
    const rows = await queryRows(
      `select event.subject_id as key, event.created_at as at, coalesce(profile.full_name, 'An administrator') as by_name
       from public.payment_audit_events event
       left join public.profiles profile on profile.id = event.actor_profile_id
       where event.subject_type = $1::text and event.action = $2::text and event.subject_id = any($3::text[])
       order by event.created_at asc`,
      [NEEDS_ATTENTION_SUBJECT_TYPE, NEEDS_ATTENTION_CHECKED_ACTION, keys],
    )
    return rows.map((row) => ({ key: String(row.key), at: iso(row.at) ?? '', byName: String(row.by_name) }))
  }

  /** Every item, split into open and checked. */
  async function list(now: Date = new Date()): Promise<{ open: NeedsAttentionItem[]; checked: NeedsAttentionItem[] }> {
    const items = needsAttentionItems(await loadCandidates(now), now)
    return splitChecked(items, await listCheckedMarks(items.map((item) => item.key)))
  }

  /** How many items are open (the number on the Billing menu entry). */
  async function countOpen(now: Date = new Date()) {
    return (await list(now)).open.length
  }

  return { loadCandidates, listCheckedMarks, list, countOpen }
}

export type NeedsAttentionRepository = ReturnType<typeof createNeedsAttentionRepository>

export const needsAttentionRepository = createNeedsAttentionRepository()

export type MarkCheckedOutcome = { status: 'recorded'; item: NeedsAttentionItem } | { status: 'already_checked' } | { status: 'not_found' }

/**
 * "Mark as checked": records one payment_audit_events row (actor: the administrator, subject: the item key), in the
 * caller's transaction. Only a key the list shows as open now is recorded; a second click (or a second administrator at
 * the same moment: the key is locked first) changes nothing. Nothing else is written.
 */
export async function recordNeedsAttentionChecked(tx: DatabaseQueryClient, input: { key: string; adminId: string; now: Date }): Promise<MarkCheckedOutcome> {
  await tx.query(`select pg_advisory_xact_lock(hashtext('billing_needs_attention:' || $1::text))`, [input.key])
  const repository = createNeedsAttentionRepository({ query: async (text, values) => (await tx.query<Row>(text, values)).rows })
  const { open, checked } = await repository.list(input.now)
  if (checked.some((item) => item.key === input.key)) return { status: 'already_checked' }
  const item = open.find((entry) => entry.key === input.key)
  if (!item) return { status: 'not_found' }
  await recordPaymentAudit(tx, {
    actorType: 'admin',
    actorProfileId: input.adminId,
    subjectType: NEEDS_ATTENTION_SUBJECT_TYPE,
    subjectId: item.key,
    action: NEEDS_ATTENTION_CHECKED_ACTION,
    amountMinor: item.amountMinor,
    currency: 'INR',
    provider: 'cashfree',
    providerReference: item.providerSubscriptionId,
    details: { kind: kindOfKey(item.key), checkoutId: item.checkoutId, ...(item.paymentId ? { paymentId: item.paymentId } : {}) },
  })
  return { status: 'recorded', item }
}
