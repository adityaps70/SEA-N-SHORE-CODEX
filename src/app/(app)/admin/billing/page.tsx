import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { AdminChip, AdminEmptyState, AdminFilterBar, AdminPageHeader, AdminPanel, formatAdminDate, type AdminChipTone } from '@/features/admin/components/admin-ui'
import { subscriptionChargeMode } from '@/features/billing/billing-config'
import { adminPaymentStatus, paymentMethodLabel } from '@/features/billing/billing-view'
import { AdminCancelSubscription, AdminTrialControls, PlanPriceEditor, UsdPlanPricesSwitch } from '@/features/billing/components/admin-billing-controls'
import { usdPricesComplete } from '@/features/billing/plan-currency'
import { planCurrencyContext } from '@/features/billing/plan-currency-context'
import { AdminTestPriceForm, AdminTestPriceSwitchOff } from '@/features/billing/components/admin-test-price-controls'
import { INTERVAL_LABELS, PLAN_LABELS, PAID_PLAN_CODES, BILLING_INTERVALS, TRIAL_MONTHS, trialDaysLeft } from '@/features/billing/plans'
import { subscriptionRepository } from '@/features/billing/subscription-repository'
import { subscriptionService } from '@/features/billing/subscription-service'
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
  const [prices, history, subscriptions, payments, configuration, trials, testPrices, usd] = await Promise.all([
    subscriptionRepository.listActivePrices(),
    subscriptionRepository.listPriceHistory(40),
    subscriptionRepository.listSubscriptionsForAdmin({ status, limit: 100 }),
    subscriptionRepository.listRecentPaymentsForAdmin(50),
    subscriptionService.isConfigured().catch(() => ({ configured: false as const, environment: null })),
    subscriptionRepository.listTrialsForAdmin(200).catch(() => []),
    subscriptionRepository.listAdminTestPrices().catch(() => []),
    planCurrencyContext.usdStatus(),
  ])
  const chargeMode = subscriptionChargeMode()
  const now = new Date()
  const runningTrials = trials.filter((row) => row.access?.status === 'trialing' && !row.trial.endedAt && Date.parse(row.trial.endsAt) > now.getTime())

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Billing"
        description="Prices for Creator Pro and Organization Pro, every subscription and its payments. Changing a price only affects new subscribers."
        meta={`${subscriptions.length} subscription${subscriptions.length === 1 ? '' : 's'}`}
      />

      <p className="text-sm"><Link href="/admin/billing/coupons" className="font-semibold text-ocean-700 hover:underline">Coupons →</Link></p>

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

      <AdminPanel className="space-y-3 p-4">
        <h3 className="font-semibold text-navy-950">USD prices for members outside India</h3>
        <p className="text-sm text-muted">
          Members whose profile country (or organization country) is outside India see and pay plan prices in US dollars, by card, once all of these are in place. Signed-out visitors see USD by their location. Anyone with India on their profile, and everyone already subscribed, keeps rupees.
        </p>
        <ul className="flex flex-wrap gap-2">
          <li><AdminChip tone={usd.switchOn ? 'success' : 'neutral'}>{usd.switchOn ? 'Switch: on' : 'Switch: off'}</AdminChip></li>
          <li><AdminChip tone={usd.international ? 'success' : 'warning'}>{usd.international ? 'Cashfree international: on' : 'Cashfree international: off'}</AdminChip></li>
          <li><AdminChip tone={usd.lutArn ? 'success' : 'warning'}>{usd.lutArn ? `LUT for this year: ${usd.lutArn}` : 'No LUT for this year (Admin › Payments › Tax)'}</AdminChip></li>
          {PAID_PLAN_CODES.map((plan) => (
            <li key={plan}>
              <AdminChip tone={usdPricesComplete(prices, plan) ? 'success' : 'warning'}>
                {PLAN_LABELS[plan]}: {usdPricesComplete(prices, plan) ? 'USD price set for every option' : 'USD price missing for an option'}
              </AdminChip>
            </li>
          ))}
          <li><AdminChip tone={usd.live ? 'success' : 'info'}>{usd.live ? 'Members outside India see USD now' : 'Everyone sees rupees now'}</AdminChip></li>
        </ul>
        <UsdPlanPricesSwitch enabled={usd.switchOn} />
      </AdminPanel>

      <AdminPanel>
        <div className="border-b border-mist-100 px-4 py-3">
          <h3 className="font-semibold text-navy-950">Prices</h3>
          <p className="text-sm text-muted">Amounts in rupees (and US dollars for members outside India), charged every month, six months or year until the subscriber cancels. Creator Pro starts with {TRIAL_MONTHS.creator_pro} months free, Organization Pro with {TRIAL_MONTHS.organization_pro}.</p>
        </div>
        <ul className="divide-y divide-mist-100">
          {PAID_PLAN_CODES.flatMap((plan) => BILLING_INTERVALS.map((interval) => {
            const price = prices.find((entry) => entry.planCode === plan && entry.interval === interval && entry.currency === 'INR') ?? null
            const usdPrice = prices.find((entry) => entry.planCode === plan && entry.interval === interval && entry.currency === 'USD') ?? null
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
                {price || usdPrice ? (
                  <>
                    <div className="min-w-0 sm:pl-4" data-testid={`usd-price-${plan}-${interval}`}>
                      <p className="text-sm text-navy-800">
                        <span className="font-semibold">USD: </span>
                        {usdPrice ? `${formatMoney(usdPrice.amountMinor, 'USD')} ${INTERVAL_LABELS[interval].per}` : 'Not set (members outside India keep rupees for this plan)'}
                        {usdPrice ? <span className="text-muted"> · since {formatAdminDate(usdPrice.createdAt)}</span> : null}
                      </p>
                      {usdPrice?.providerPlanId ? <p className="text-xs text-muted">Cashfree plan {usdPrice.providerPlanId} ({usdPrice.providerEnvironment})</p> : null}
                    </div>
                    <PlanPriceEditor plan={plan} interval={interval} label={`${label} USD`} currency="USD" currentRupees={usdPrice ? minorToPriceInput(usdPrice.amountMinor, 'USD') : ''} />
                  </>
                ) : null}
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
                  {PLAN_LABELS[price.planCode]} {INTERVAL_LABELS[price.interval].adjective.toLowerCase()}: {formatMoney(price.amountMinor, price.currency)} (from {formatAdminDate(price.createdAt)})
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

      <AdminPanel>
        <div className="border-b border-mist-100 px-4 py-3">
          <h3 className="font-semibold text-navy-950">Free trials</h3>
          <p className="text-sm text-muted">{runningTrials.length} running. Every member and organization gets one trial, ever; extend or end a running one here.</p>
        </div>
        {trials.length ? (
          <ul className="divide-y divide-mist-100" aria-label="Free trials">
            {trials.map(({ trial, access, subjectName, subjectHref }) => {
              const running = runningTrials.some((row) => row.trial.id === trial.id)
              const outcome = running
                ? { tone: 'info' as AdminChipTone, label: `Running · ${trialDaysLeft(now, new Date(trial.endsAt))} days left` }
                : trial.endedReason === 'converted' || (access && access.billingProvider !== 'trial')
                  ? { tone: 'success' as AdminChipTone, label: 'Converted to a paid plan' }
                  : trial.endedReason === 'admin_ended'
                    ? { tone: 'neutral' as AdminChipTone, label: 'Ended by the team' }
                    : { tone: 'neutral' as AdminChipTone, label: 'Ended' }
              return (
                <li key={trial.id} className="grid gap-3 px-4 py-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] lg:items-start">
                  <div className="min-w-0">
                    <Link href={subjectHref} className="font-semibold text-ocean-700 hover:underline">{subjectName}</Link>
                    <p className="text-sm text-navy-800">{PLAN_LABELS[trial.planCode]} · {TRIAL_MONTHS[trial.planCode]}-month trial</p>
                    <div className="mt-1"><AdminChip tone={outcome.tone}>{outcome.label}</AdminChip></div>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                    <dt className="text-muted">Started</dt>
                    <dd className="font-medium text-navy-950">{formatAdminDate(trial.startedAt)}</dd>
                    <dt className="text-muted">{trial.endedAt && !running ? 'Ended' : 'Ends'}</dt>
                    <dd className="font-medium text-navy-950">{formatAdminDate(trial.endedAt && !running ? trial.endedAt : trial.endsAt)}</dd>
                    {trial.extendedAt ? (
                      <>
                        <dt className="text-muted">Extended</dt>
                        <dd className="font-medium text-navy-950">{formatAdminDate(trial.extendedAt)}</dd>
                      </>
                    ) : null}
                  </dl>
                  <div className="lg:w-64">
                    {running ? <AdminTrialControls trialId={trial.id} subjectName={subjectName} planLabel={PLAN_LABELS[trial.planCode]} endsOn={formatAdminDate(trial.endsAt)} /> : null}
                  </div>
                </li>
              )
            })}
          </ul>
        ) : (
          <AdminEmptyState title="No free trials yet" description="Trials appear here as soon as a member or organization starts one." />
        )}
      </AdminPanel>

      <section className="space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <h3 className="text-lg font-semibold text-navy-950">Subscriptions</h3>
          <AdminFilterBar
            label="Filter subscriptions by status"
            options={STATUS_FILTERS.map((filter) => ({
              href: filter.value ? `/admin/billing?status=${filter.value}` : '/admin/billing',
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
                        {checkout ? ` · ${formatMoney(checkout.amountMinor, checkout.currency)} ${INTERVAL_LABELS[checkout.interval].per}` : ' · given by the team'}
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
                <span className="font-semibold text-navy-950 sm:text-right">{formatMoney(payment.amountMinor, payment.currency)}</span>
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
