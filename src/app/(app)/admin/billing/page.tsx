import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { AdminChip, AdminEmptyState, AdminFilterBar, AdminPageHeader, AdminPanel, formatAdminDate, type AdminChipTone } from '@/features/admin/components/admin-ui'
import { subscriptionChargeMode } from '@/features/billing/billing-config'
import { adminPaymentStatus, paymentMethodLabel } from '@/features/billing/billing-view'
import { AdminCancelSubscription, PlanPriceEditor } from '@/features/billing/components/admin-billing-controls'
import { AdminTestPriceForm, AdminTestPriceSwitchOff } from '@/features/billing/components/admin-test-price-controls'
import { EarlyAccessManager, PlanTrialSwitch, TestTrialDaysForm, type EarlyAccessListEntry } from '@/features/billing/components/admin-trial-settings'
import { AdminTrialsList } from '@/features/billing/components/admin-trials-list'
import { AdminNeedsAttention } from '@/features/billing/components/admin-needs-attention'
import { needsAttentionRepository } from '@/features/billing/needs-attention-repository'
import { INTERVAL_LABELS, PLAN_LABELS, PAID_PLAN_CODES, BILLING_INTERVALS, TRIAL_MONTHS } from '@/features/billing/plans'
import { subscriptionRepository } from '@/features/billing/subscription-repository'
import { subscriptionService } from '@/features/billing/subscription-service'
import { adminTrialSummary, formatSwitchMoment, mandateTrialsInEffect, parseTrialTypeFilter, TRIAL_TYPE_FILTERS } from '@/features/billing/trial-admin'
import { trialAdminRepository } from '@/features/billing/trial-admin-repository'
import { loadPlanTrialSettings } from '@/features/billing/trial-offer'
import { TEST_TRIAL_DAYS_MAX, TEST_TRIAL_DAYS_MIN } from '@/features/site-settings/schemas'
import { formatMoney, minorToPriceInput } from '@/features/payments/currency'
import { requireAdminAccess } from '@/features/admin/admin-access'

export const metadata: Metadata = { title: 'Billing · Admin' }
export const dynamic = 'force-dynamic'

type SearchParams = Promise<Record<string, string | string[] | undefined>>

const STATUS_FILTERS = [
  { value: null, label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'trialing', label: 'On trial' },
  { value: 'past_due', label: 'Payment failed' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'expired', label: 'Ended' },
] as const

const accessTone: Record<string, AdminChipTone> = { active: 'success', trialing: 'info', past_due: 'warning', cancelled: 'neutral', expired: 'neutral', pending: 'info' }
const accessLabel: Record<string, string> = { active: 'Active', trialing: 'Trial', past_due: 'Payment failed', cancelled: 'Cancelled', expired: 'Ended', pending: 'Pending' }

function first(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value
}

/** This page's link with the subscription status filter and the trial type filter (?trials=) kept together. */
function billingHref(filters: { status: string | null; trials: string | null }) {
  const query = new URLSearchParams()
  if (filters.status) query.set('status', filters.status)
  if (filters.trials) query.set('trials', filters.trials)
  const text = query.toString()
  return text ? `/admin/billing?${text}` : '/admin/billing'
}

async function earlyAccessEntries(settings: { earlyAccessProfileIds: string[]; earlyAccessCompanyIds: string[] }): Promise<EarlyAccessListEntry[]> {
  try {
    const accounts = await trialAdminRepository.describeAccounts({ profileIds: settings.earlyAccessProfileIds, companyIds: settings.earlyAccessCompanyIds })
    return accounts.map((account) => ({
      ...account,
      href: account.name === null ? null : account.kind === 'profile' ? `/admin/users/${account.id}` : '/admin/organizations',
    }))
  } catch {
    // The ids still show (and can be removed) when the names cannot be read.
    return [
      ...settings.earlyAccessProfileIds.map((id) => ({ kind: 'profile' as const, id, name: 'Name could not be loaded', href: null })),
      ...settings.earlyAccessCompanyIds.map((id) => ({ kind: 'company' as const, id, name: 'Name could not be loaded', href: null })),
    ]
  }
}

/**
 * Plan prices, subscriptions and subscription payments. Price changes create a new
 * price row (existing subscribers keep theirs). Plans can still be given without
 * payment from each member's or organization's Access page (entitlement grants).
 */
export default async function AdminBillingPage({ searchParams }: { searchParams?: SearchParams }) {
  try {
    await requireAdminAccess('platform')
  } catch (error) {
    if (error instanceof Error && error.message === 'admin_forbidden') notFound()
    throw error
  }
  const params = (await searchParams) ?? {}
  const status = first(params.status) ?? null
  const trialType = parseTrialTypeFilter(first(params.trials))
  const trialTypeParam = TRIAL_TYPE_FILTERS.find((filter) => filter.value === trialType)?.param ?? null
  const [prices, history, subscriptions, payments, configuration, trials, testPrices, trialSettings, needsAttention] = await Promise.all([
    subscriptionRepository.listActivePrices(),
    subscriptionRepository.listPriceHistory(40),
    subscriptionRepository.listSubscriptionsForAdmin({ status, limit: 100 }),
    subscriptionRepository.listRecentPaymentsForAdmin(50),
    subscriptionService.isConfigured().catch(() => ({ configured: false as const, environment: null })),
    subscriptionRepository.listTrialsForAdmin(200, { terms: trialType }).catch(() => []),
    subscriptionRepository.listAdminTestPrices().catch(() => []),
    // A failed read shows (and acts as) the defaults: nobody early, every switch off.
    loadPlanTrialSettings(),
    // Owner (31 Dec): read-only; a failed read shows a message instead of the list.
    needsAttentionRepository.list().catch(() => null),
  ])
  const chargeMode = subscriptionChargeMode()
  const now = new Date()
  const trialRows = trials.map((row) => ({ row, summary: adminTrialSummary(row, { now, refundWindow48h: trialSettings.refundWindow48h }) }))
  const runningTrials = trialRows.filter(({ summary }) => summary.running).length
  const switched = mandateTrialsInEffect(now)
  const earlyAccess = await earlyAccessEntries(trialSettings)

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Billing"
        description="Prices for Creator Pro and Organization Pro, every subscription and its payments. Changing a price only affects new subscribers."
        meta={`${subscriptions.length} subscription${subscriptions.length === 1 ? '' : 's'}`}
      />

      <p className="text-sm"><Link href="/admin/billing/coupons" className="font-semibold text-ocean-700 hover:underline">Coupons →</Link></p>

      {/* Owner (31 Dec): billing cases a person should look at. The list never charges, refunds or cancels anything. */}
      <AdminPanel>
        <div className="border-b border-mist-100 px-4 py-3">
          <h3 className="font-semibold text-navy-950">
            {needsAttention?.open.length ? `Needs attention (${needsAttention.open.length})` : 'Needs attention'}
          </h3>
          <p className="text-sm text-muted">A new auto-pay we could not cancel, payments to review for a refund, auto-pay payments more than 2 days late (bank mandates 5), first payments Cashfree moved more than 8 days, and payments for less than the price. Nothing here charges, refunds or cancels anything; refunds and cancellations are made in the Cashfree dashboard.</p>
        </div>
        <AdminNeedsAttention list={needsAttention} />
      </AdminPanel>

      <AdminPanel className="p-4">
        <ul className="flex flex-wrap gap-2">
          <li>
            <AdminChip tone={configuration.configured ? 'success' : 'warning'}>
              {configuration.configured ? `Cashfree connected (${configuration.environment})` : 'Cashfree not set up — checkout is off'}
            </AdminChip>
          </li>
          <li><AdminChip tone="info">{chargeMode === 'merchant' ? 'Renewals raised by our billing job' : 'Renewals charged automatically by Cashfree'}</AdminChip></li>
        </ul>
      </AdminPanel>

      <AdminPanel>
        <div className="border-b border-mist-100 px-4 py-3">
          <h3 className="font-semibold text-navy-950">Prices</h3>
          <p className="text-sm text-muted">Amounts in rupees, charged every month, six months or year until the subscriber cancels. Creator Pro starts with {TRIAL_MONTHS.creator_pro} months free, Organization Pro with {TRIAL_MONTHS.organization_pro}.</p>
        </div>
        <ul className="divide-y divide-mist-100">
          {PAID_PLAN_CODES.flatMap((plan) => BILLING_INTERVALS.map((interval) => {
            const price = prices.find((entry) => entry.planCode === plan && entry.interval === interval) ?? null
            const label = `${PLAN_LABELS[plan]} ${INTERVAL_LABELS[interval].adjective.toLowerCase()}`
            return (
              <li key={`${plan}-${interval}`} className="grid gap-3 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
                <div className="min-w-0">
                  <p className="font-semibold text-navy-950">{label}</p>
                  <p className="text-sm text-navy-800">
                    {price ? `${formatMoney(price.amountMinor, 'INR')} ${INTERVAL_LABELS[interval].per}` : 'No price — this option can’t be bought'}
                    {price ? <span className="text-muted"> · since {formatAdminDate(price.createdAt)}</span> : null}
                  </p>
                  {price ? (
                    <p className="text-xs text-muted">
                      {price.providerPlanId ? `Cashfree plan ${price.providerPlanId} (${price.providerEnvironment})` : 'Cashfree plan is created at the first checkout'}
                    </p>
                  ) : null}
                </div>
                <PlanPriceEditor plan={plan} interval={interval} label={label} currentRupees={price ? minorToPriceInput(price.amountMinor, 'INR') : ''} />
              </li>
            )
          }))}
        </ul>
        {history.some((price) => !price.active && !price.adminOnly) ? (
          <details className="border-t border-mist-100 px-4 py-3">
            <summary className="cursor-pointer text-sm font-semibold text-ocean-700 hover:underline">Previous prices</summary>
            <ul className="mt-2 space-y-1 text-sm text-navy-800">
              {history.filter((price) => !price.active && !price.adminOnly).map((price) => (
                <li key={price.id}>
                  {PLAN_LABELS[price.planCode]} {INTERVAL_LABELS[price.interval].adjective.toLowerCase()}: {formatMoney(price.amountMinor, 'INR')} (from {formatAdminDate(price.createdAt)})
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </AdminPanel>

      {/* Owner (2 Dec): admin-only test prices for a supervised live test of Plan coupons Part B. */}
      <AdminPanel>
        <div className="border-b border-mist-100 px-4 py-3">
          <h3 className="font-semibold text-navy-950">Test prices (admins only)</h3>
          <p className="text-sm text-muted">A price charged every day, at least ₹10, that only Sea N Shore administrators see and can buy on their own billing page. Members, the public price pages and plan cards never show it. Switch it off when the test is done.</p>
        </div>
        <AdminTestPriceForm />
        {testPrices.length ? (
          <ul className="divide-y divide-mist-100 border-t border-mist-100">
            {testPrices.map((price) => {
              const label = `Test price (admins only): ${PLAN_LABELS[price.planCode]} ${formatMoney(price.amountMinor, 'INR')} ${INTERVAL_LABELS[price.interval].per}`
              return (
                <li key={price.id} className="grid gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                  <p className="flex flex-wrap items-center gap-2 text-sm text-navy-900">
                    {label} <AdminChip tone={price.active ? 'warning' : 'neutral'}>{price.active ? 'On' : 'Off'}</AdminChip>
                    <span className="text-muted">· since {formatAdminDate(price.createdAt)}</span>
                  </p>
                  {price.active ? <AdminTestPriceSwitchOff priceId={price.id} label={label} /> : null}
                </li>
              )
            })}
          </ul>
        ) : null}
      </AdminPanel>

      {/* Owner (10 Dec): auto-pay free trials from 1 Jan 2027, and the switches around that date. */}
      <AdminPanel>
        <div className="border-b border-mist-100 px-4 py-3">
          <h3 className="font-semibold text-navy-950">Free trials from 1 Jan 2027</h3>
          <p className="text-sm text-muted">From this moment every new free trial is a one-month auto-pay trial: it starts once an auto-pay mandate is approved and the first payment is taken when it ends. Trials started before keep their terms. Every change here is recorded.</p>
        </div>
        <div className="space-y-5 px-4 py-4">
          <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[12rem_minmax(0,1fr)]" data-testid="mandate-trials-switch-moment">
            <dt className="text-muted">Switch moment</dt>
            <dd className="font-medium text-navy-950">{formatSwitchMoment()}</dd>
            <dt className="text-muted">In effect now</dt>
            <dd className="font-medium text-navy-950">
              <AdminChip tone={switched ? 'success' : 'neutral'}>{switched ? 'Yes: every new trial is an auto-pay trial' : 'Not yet: only early-access accounts get the auto-pay trial'}</AdminChip>
            </dd>
          </dl>
          <PlanTrialSwitch
            setting="trialsOutsideIndia"
            enabled={trialSettings.trialsOutsideIndia}
            label="Members outside India can start the auto-pay trial"
            explanation="Outside India means: a member with neither country of residence nor nationality India, and at least one of them known; an organization whose country is not India. A country that is not known counts as India."
          />
          <PlanTrialSwitch
            setting="refundWindow48h"
            enabled={trialSettings.refundWindow48h}
            label="48-hour refund after the first trial payment"
            explanation="Shows the 48-hour refund sentence in Refunds & cancellation and marks eligible payments in the trials list. Refunds are made by hand."
          />
          <PlanTrialSwitch
            setting="merchantChargedTrials"
            enabled={trialSettings.merchantChargedTrials}
            label="Charge new auto-pay trials from our billing job (fallback)"
            explanation="Off by default. When on, a new trial’s auto-pay is set up with no date at Cashfree, and our billing job takes the first payment when the trial ends (as for coupon discounts). Trials already started keep Cashfree’s date. It can only be turned on after its database change is applied."
          />
          <section className="space-y-2 border-t border-mist-100 pt-4" aria-labelledby="early-access-heading">
            <h4 id="early-access-heading" className="text-sm font-semibold text-navy-950">Early access</h4>
            <p className="text-sm text-muted">
              {switched
                ? `Early access ended on ${formatSwitchMoment()}. The list is kept for the record.`
                : `These members and organizations are offered the auto-pay trial now, before ${formatSwitchMoment()}. Everyone else keeps the no-payment trial until then.`}
            </p>
            <EarlyAccessManager entries={earlyAccess} open={!switched} />
          </section>
          {switched ? null : (
            <section className="border-t border-mist-100 pt-4">
              <TestTrialDaysForm days={trialSettings.testTrialDays} min={TEST_TRIAL_DAYS_MIN} max={TEST_TRIAL_DAYS_MAX} />
            </section>
          )}
        </div>
      </AdminPanel>

      <AdminPanel>
        <div className="flex flex-col gap-2 border-b border-mist-100 px-4 py-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h3 className="font-semibold text-navy-950">Free trials</h3>
            <p className="text-sm text-muted">{runningTrials} running. Every member and organization gets one trial, ever; extend or end a running no-payment trial here. An auto-pay trial ends on its first payment date.</p>
          </div>
          <AdminFilterBar
            label="Filter free trials by type"
            options={TRIAL_TYPE_FILTERS.map((filter) => ({
              href: billingHref({ status, trials: filter.param }),
              label: filter.label,
              active: filter.value === trialType,
            }))}
          />
        </div>
        <AdminTrialsList
          rows={trialRows}
          empty={trialType
            ? { title: 'No trials of this type', description: 'Choose All trials to see every trial.' }
            : { title: 'No free trials yet', description: 'Trials appear here as soon as a member or organization starts one.' }}
        />
      </AdminPanel>

      <section className="space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="text-lg font-semibold text-navy-950">Subscriptions</h3>
          <AdminFilterBar
            label="Filter subscriptions by status"
            options={STATUS_FILTERS.map((filter) => ({
              href: billingHref({ status: filter.value, trials: trialTypeParam }),
              label: filter.label,
              active: (filter.value ?? null) === status,
            }))}
          />
        </div>
        <AdminPanel>
          {subscriptions.length ? (
            <ul className="divide-y divide-mist-100">
              {subscriptions.map(({ access, current, subjectName, subjectHref, checkout }) => {
                return (
                  <li key={access.id} className="grid gap-3 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-start">
                    <div className="min-w-0">
                      <Link href={subjectHref} className="font-semibold text-ocean-700 hover:underline">{subjectName}</Link>
                      <p className="text-sm text-navy-800">
                        {PLAN_LABELS[access.planCode]}
                        {checkout ? ` · ${formatMoney(checkout.amountMinor, 'INR')} ${INTERVAL_LABELS[checkout.interval].per}` : ' · given by the team'}
                      </p>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        <AdminChip tone={accessTone[access.status] ?? 'neutral'}>{accessLabel[access.status] ?? access.status}</AdminChip>
                        {current && checkout ? <AdminChip tone={access.cancelAtPeriodEnd ? 'neutral' : 'info'}>{access.cancelAtPeriodEnd ? 'Auto-renew off' : 'Auto-renew on'}</AdminChip> : null}
                        {current && !checkout ? <AdminChip tone="neutral">No payment mandate</AdminChip> : null}
                      </div>
                    </div>
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                      <dt className="text-muted">Access until</dt>
                      <dd className="font-medium text-navy-950">{access.periodEndsAt ? formatAdminDate(access.periodEndsAt) : 'No end date'}</dd>
                      <dt className="text-muted">Next payment</dt>
                      <dd className="font-medium text-navy-950">{checkout && current && !access.cancelAtPeriodEnd ? formatAdminDate(checkout.nextChargeAt) : '—'}</dd>
                      <dt className="text-muted">Method</dt>
                      <dd className="font-medium text-navy-950">{checkout ? paymentMethodLabel(checkout.paymentMethod) ?? 'Mandate' : 'None'}</dd>
                      {checkout ? (
                        <>
                          <dt className="text-muted">Cashfree id</dt>
                          <dd className="break-all font-mono text-xs text-navy-900">{checkout.providerSubscriptionId}</dd>
                        </>
                      ) : null}
                    </dl>
                    <div className="lg:w-64">
                      {current ? (
                        <AdminCancelSubscription
                          accessId={access.id}
                          subjectName={subjectName}
                          planLabel={PLAN_LABELS[access.planCode]}
                          accessUntil={checkout?.paidThroughAt ? formatAdminDate(checkout.paidThroughAt) : access.periodEndsAt ? formatAdminDate(access.periodEndsAt) : null}
                        />
                      ) : null}
                    </div>
                  </li>
                )
              })}
            </ul>
          ) : (
            <AdminEmptyState title="No subscriptions" description={status ? 'No subscription has this status.' : 'Nobody has subscribed yet.'} />
          )}
        </AdminPanel>
        <p className="text-sm text-muted">
          To give a plan without payment, open the member in{' '}
          <Link href="/admin/users" className="font-semibold text-ocean-700 hover:underline">Users</Link>
          {' '}or the organization in{' '}
          <Link href="/admin/organizations" className="font-semibold text-ocean-700 hover:underline">Organizations</Link>
          {' '}and grant the access there.
        </p>
      </section>

      <AdminPanel>
        <div className="border-b border-mist-100 px-4 py-3">
          <h3 className="font-semibold text-navy-950">Recent payments</h3>
          <p className="text-sm text-muted">Renewal charges reported by Cashfree. Refunds are made in the Cashfree dashboard.</p>
        </div>
        {payments.length ? (
          <ul className="divide-y divide-mist-100">
            {payments.map((payment) => (
              <li key={payment.id} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[8rem_minmax(0,1fr)_7rem_7rem] sm:items-center sm:gap-4">
                <span className="text-navy-900">{formatAdminDate(payment.paidAt ?? payment.createdAt)}</span>
                <span className="min-w-0">
                  <span className="font-semibold text-navy-950">{payment.subjectName}</span>
                  <span className="text-muted"> · {PLAN_LABELS[payment.planCode]} {INTERVAL_LABELS[payment.interval].adjective.toLowerCase()}{payment.paymentType === 'AUTH' ? ' · approval' : ''}</span>
                  {payment.failureReason && payment.status === 'failed' ? <span className="block text-xs text-red-700">{payment.failureReason}</span> : null}
                </span>
                <span className="font-semibold text-navy-950 sm:text-right">{formatMoney(payment.amountMinor, 'INR')}</span>
                <span className="sm:justify-self-end"><AdminChip tone={adminPaymentStatus(payment).tone}>{adminPaymentStatus(payment).label}</AdminChip></span>
              </li>
            ))}
          </ul>
        ) : (
          <AdminEmptyState title="No payments yet" />
        )}
      </AdminPanel>
    </div>
  )
}
