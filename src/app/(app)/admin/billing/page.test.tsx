import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminTrialRow } from '@/features/billing/subscription-repository'
import type { NeedsAttentionItem } from '@/features/billing/needs-attention'
import type { AccessRecord, CheckoutRecord, PaymentRecord, TrialRecord } from '@/features/billing/subscription-types'
import { SITE_SETTING_DEFAULTS, type PlanTrials2027 } from '@/features/site-settings/schemas'

/**
 * Admin › Billing (owner, 10 Dec): the "Free trials from 1 Jan 2027" panel and the free trials list with trial types,
 * auto-pay facts and the 48-hour refund marker. Repositories and actions are mocked; placeholder data only.
 */

const mocks = vi.hoisted(() => ({
  requireAdminAccess: vi.fn(),
  listTrialsForAdmin: vi.fn(),
  loadPlanTrialSettings: vi.fn(),
  describeAccounts: vi.fn(),
  refresh: vi.fn(),
  listNeedsAttention: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  notFound: () => { throw new Error('NEXT_NOT_FOUND') },
  useRouter: () => ({ refresh: mocks.refresh }),
}))
vi.mock('@/features/admin/admin-access', () => ({ requireAdminAccess: mocks.requireAdminAccess }))
vi.mock('@/features/billing/subscription-repository', () => ({
  subscriptionRepository: {
    listActivePrices: async () => [],
    listPriceHistory: async () => [],
    listSubscriptionsForAdmin: async () => [],
    listRecentPaymentsForAdmin: async () => [],
    listAdminTestPrices: async () => [],
    listTrialsForAdmin: mocks.listTrialsForAdmin,
  },
}))
vi.mock('@/features/billing/subscription-service', () => ({ subscriptionService: { isConfigured: async () => ({ configured: true, environment: 'sandbox' }) } }))
vi.mock('@/features/billing/trial-offer', () => ({ loadPlanTrialSettings: mocks.loadPlanTrialSettings }))
vi.mock('@/features/billing/trial-admin-repository', () => ({ trialAdminRepository: { describeAccounts: mocks.describeAccounts } }))
vi.mock('@/features/billing/admin-actions', () => ({
  adminCancelSubscriptionAction: vi.fn(), adminEndTrialAction: vi.fn(), adminExtendTrialAction: vi.fn(), updatePlanPriceAction: vi.fn(),
  createAdminTestPriceAction: vi.fn(), switchOffAdminTestPriceAction: vi.fn(),
}))
vi.mock('@/features/billing/needs-attention-repository', () => ({ needsAttentionRepository: { list: mocks.listNeedsAttention } }))
vi.mock('@/features/billing/needs-attention-actions', () => ({ markNeedsAttentionCheckedAction: vi.fn() }))
vi.mock('@/features/billing/trial-admin-actions', () => ({
  addEarlyAccessAction: vi.fn(), removeEarlyAccessAction: vi.fn(), setPlanTrialSwitchAction: vi.fn(), setTestTrialDaysAction: vi.fn(),
}))

import AdminBillingPage from './page'

const MEMBER = '22222222-2222-4222-8222-222222222222'
const COMPANY = '33333333-3333-4333-8333-333333333333'
const FREE_UNTIL = '2027-02-05T04:30:00.000Z'

function trial(id: string, overrides: Partial<TrialRecord> = {}): TrialRecord {
  return {
    id, subject: { kind: 'profile', profileId: MEMBER }, planCode: 'creator_pro', startedBy: MEMBER, startedAt: '2027-01-05T04:30:00.000Z',
    endsAt: FREE_UNTIL, endedAt: null, endedReason: null, extendedBy: null, extendedAt: null, reminder7dSentAt: null, reminder1dSentAt: null,
    terms: 'mandate', checkoutId: `${id.slice(0, 8)}-5555-4555-8555-555555555555`, createdAt: '2027-01-05T04:30:00.000Z', updatedAt: '2027-01-05T04:30:00.000Z',
    ...overrides,
  }
}

function checkout(overrides: Partial<CheckoutRecord> = {}): CheckoutRecord {
  return {
    id: '55555555-5555-4555-8555-555555555555', subject: { kind: 'profile', profileId: MEMBER }, createdBy: MEMBER, planCode: 'creator_pro',
    planPriceId: '66666666-6666-4666-8666-666666666666', interval: 'month', amountMinor: 49900, currency: 'INR', environment: 'sandbox',
    providerSubscriptionId: 'sns_sub_placeholder', cfSubscriptionId: null, sessionId: null, status: 'active', providerStatus: 'ACTIVE', paymentMethod: 'upi',
    startsAt: FREE_UNTIL, couponFreeUntil: null, trialUntil: FREE_UNTIL, nextChargeAt: FREE_UNTIL, paidThroughAt: null, replacesCheckoutId: null,
    failureReason: null, lastCheckedAt: null, lastStatusEventAt: null, activatedAt: '2027-01-05T04:30:00.000Z', cancelledAt: null,
    createdAt: '2027-01-05T04:30:00.000Z', updatedAt: '2027-01-05T04:30:00.000Z', ...overrides,
  }
}

function access(overrides: Partial<AccessRecord> = {}): AccessRecord {
  return {
    id: '77777777-7777-4777-8777-777777777777', subject: { kind: 'profile', profileId: MEMBER }, planCode: 'creator_pro', status: 'active',
    billingProvider: 'cashfree', providerSubscriptionId: 'sns_sub_placeholder', periodStartedAt: '2027-01-05T04:30:00.000Z',
    periodEndsAt: '2027-02-08T04:30:00.000Z', cancelAtPeriodEnd: false, createdAt: '2027-01-05T04:30:00.000Z', updatedAt: '2027-01-05T04:30:00.000Z', ...overrides,
  }
}

function payment(overrides: Partial<PaymentRecord> = {}): PaymentRecord {
  return {
    id: '88888888-8888-4888-8888-888888888888', checkoutId: '55555555-5555-4555-8555-555555555555', subject: { kind: 'profile', profileId: MEMBER },
    providerPaymentId: null, cfPaymentId: null, paymentType: 'CHARGE', amountMinor: 49900, currency: 'INR', status: 'success', rawStatus: 'SUCCESS',
    failureReason: null, periodStart: FREE_UNTIL, periodEnd: '2027-03-05T04:30:00.000Z', scheduledFor: FREE_UNTIL, paidAt: '2027-02-05T06:00:00.000Z',
    createdAt: '2027-02-05T06:00:00.000Z', updatedAt: '2027-02-05T06:00:00.000Z', ...overrides,
  }
}

const paidRow: AdminTrialRow = {
  trial: trial('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', { endedAt: '2027-02-05T06:30:00.000Z', endedReason: 'converted' }),
  access: access({ cancelAtPeriodEnd: true }),
  subjectName: 'Placeholder Paid Member',
  subjectHref: `/admin/users/${MEMBER}`,
  checkout: checkout({ status: 'cancelled', cancelledAt: '2027-02-06T02:00:00.000Z', nextChargeAt: '2027-03-05T04:30:00.000Z' }),
  firstCharge: payment(),
  pausedAt: null,
}

const runningRow: AdminTrialRow = {
  trial: trial('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', { endsAt: '2027-03-01T04:30:00.000Z' }),
  access: access({ periodEndsAt: '2027-03-04T04:30:00.000Z' }),
  subjectName: 'Placeholder Running Member',
  subjectHref: `/admin/users/${MEMBER}`,
  checkout: checkout({ paymentMethod: null, trialUntil: '2027-03-01T04:30:00.000Z', startsAt: '2027-03-01T04:30:00.000Z', nextChargeAt: '2027-03-01T04:30:00.000Z' }),
  firstCharge: null,
  pausedAt: null,
}

const oldRow: AdminTrialRow = {
  trial: trial('cccccccc-cccc-4ccc-8ccc-cccccccccccc', { terms: 'no_payment', checkoutId: null, startedAt: '2026-12-20T04:30:00.000Z', endsAt: '2027-03-20T04:30:00.000Z' }),
  access: access({ status: 'trialing', billingProvider: 'trial', providerSubscriptionId: 'trial_cccccccc-cccc-4ccc-8ccc-cccccccccccc', periodEndsAt: '2027-03-20T04:30:00.000Z' }),
  subjectName: 'Placeholder Old Terms Member',
  subjectHref: `/admin/users/${MEMBER}`,
  checkout: null,
  firstCharge: null,
  pausedAt: null,
}

function settings(overrides: Partial<PlanTrials2027> = {}): PlanTrials2027 {
  return { ...SITE_SETTING_DEFAULTS.plan_trials_2027, ...overrides }
}

async function renderPage(searchParams: Record<string, string> = {}) {
  render(await AdminBillingPage({ searchParams: Promise.resolve(searchParams) }))
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-13T06:00:00.000Z'))
  mocks.requireAdminAccess.mockResolvedValue({ kind: 'platform', user: { id: '11111111-1111-4111-8111-111111111111' } })
  mocks.listTrialsForAdmin.mockResolvedValue([])
  mocks.loadPlanTrialSettings.mockResolvedValue(settings())
  mocks.describeAccounts.mockResolvedValue([])
  mocks.listNeedsAttention.mockResolvedValue({ open: [], checked: [] })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function trialsPanel() {
  return screen.getByRole('heading', { name: 'Free trials from 1 Jan 2027' }).closest('section')!
}

describe('Admin › Billing › Free trials from 1 Jan 2027', () => {
  it('says new trials are 1 month with auto-pay, not the old 3 and 2 months', async () => {
    await renderPage()
    expect(screen.getByText(/New free trials are 1 month, with auto-pay set up at checkout\./)).toBeInTheDocument()
    expect(screen.queryByText(/starts with \d+ months free/)).not.toBeInTheDocument()
  })

  it('shows the switch moment, not in effect yet, both switches off and nobody early by default', async () => {
    await renderPage()
    const panel = within(trialsPanel())
    expect(panel.getByText('1 Jan 2027, 00:00 IST')).toBeInTheDocument()
    expect(panel.getByText('Not yet: only early-access accounts get the auto-pay trial')).toBeInTheDocument()
    const outside = within(screen.getByTestId('plan-trial-switch-trialsOutsideIndia'))
    expect(outside.getByText('Members outside India can start the auto-pay trial', { exact: false })).toHaveTextContent('Off')
    expect(outside.getByText(/^Outside India means: a member with neither country of residence nor nationality India/)).toHaveTextContent('an organization whose country is not India. A country that is not known counts as India.')
    expect(outside.getByRole('button', { name: 'Turn on: Members outside India can start the auto-pay trial' })).toBeInTheDocument()
    const refund = within(screen.getByTestId('plan-trial-switch-refundWindow48h'))
    expect(refund.getByText('48-hour refund after the first trial payment', { exact: false })).toHaveTextContent('Off')
    expect(refund.getByText('Shows the 48-hour refund sentence in Refunds & cancellation and marks eligible payments in the trials list. Refunds are made by hand.')).toBeInTheDocument()
    expect(panel.getByText('Nobody has early access.')).toBeInTheDocument()
    expect(panel.getByLabelText('Add a member')).toBeInTheDocument()
    expect(panel.getByLabelText('Add an organization')).toBeInTheDocument()
    expect(panel.getByLabelText('Test trial length (days)')).toHaveValue('')
    expect(panel.getByText(/Applies only to early-access accounts before 1 Jan 2027\./)).toBeInTheDocument()
    expect(mocks.describeAccounts).toHaveBeenCalledWith({ profileIds: [], companyIds: [] })
  })

  it('lists the early-access member and organization by name, with the saved switches and test length', async () => {
    mocks.loadPlanTrialSettings.mockResolvedValue(settings({ earlyAccessProfileIds: [MEMBER], earlyAccessCompanyIds: [COMPANY], testTrialDays: 3, refundWindow48h: true, trialsOutsideIndia: true }))
    mocks.describeAccounts.mockResolvedValue([
      { kind: 'profile', id: MEMBER, name: 'Placeholder Tester' },
      { kind: 'company', id: COMPANY, name: null },
    ])
    await renderPage()
    const list = within(screen.getByRole('list', { name: 'Early access' }))
    expect(list.getByRole('link', { name: 'Placeholder Tester' })).toHaveAttribute('href', `/admin/users/${MEMBER}`)
    expect(list.getByText('Account not found')).toBeInTheDocument()
    expect(list.getByText(COMPANY)).toBeInTheDocument()
    expect(list.getByRole('button', { name: 'Remove Placeholder Tester from early access' })).toBeInTheDocument()
    expect(screen.getByTestId('plan-trial-switch-trialsOutsideIndia')).toHaveTextContent('On')
    expect(screen.getByTestId('plan-trial-switch-refundWindow48h')).toHaveTextContent('On')
    expect(screen.getByLabelText('Test trial length (days)')).toHaveValue('3')
  })

  it('from the switch moment: in effect, no adding to early access and no test length', async () => {
    vi.setSystemTime(new Date('2026-12-31T18:30:00.000Z'))
    mocks.loadPlanTrialSettings.mockResolvedValue(settings({ earlyAccessProfileIds: [MEMBER] }))
    mocks.describeAccounts.mockResolvedValue([{ kind: 'profile', id: MEMBER, name: 'Placeholder Tester' }])
    await renderPage()
    const panel = within(trialsPanel())
    expect(panel.getByText('Yes: every new trial is an auto-pay trial')).toBeInTheDocument()
    expect(panel.getByText(/Early access ended on 1 Jan 2027, 00:00 IST/)).toBeInTheDocument()
    expect(panel.queryByLabelText('Add a member')).not.toBeInTheDocument()
    expect(panel.queryByLabelText('Test trial length (days)')).not.toBeInTheDocument()
    expect(panel.getByRole('button', { name: 'Remove Placeholder Tester from early access' })).toBeInTheDocument()
  })
})

describe('Admin › Billing › Free trials list', () => {
  beforeEach(() => {
    vi.setSystemTime(new Date('2027-02-07T00:00:00.000Z'))
    mocks.listTrialsForAdmin.mockResolvedValue([paidRow, runningRow, oldRow])
  })

  function rowOf(name: string) {
    return within(screen.getByRole('link', { name }).closest('li')!)
  }

  it('shows each trial’s type, and the auto-pay facts with the 48-hour marker while that switch is on', async () => {
    mocks.loadPlanTrialSettings.mockResolvedValue(settings({ refundWindow48h: true }))
    await renderPage()
    expect(mocks.listTrialsForAdmin).toHaveBeenCalledWith(200, { terms: null })
    expect(screen.getByText(/^2 running\./)).toBeInTheDocument()

    const paid = rowOf('Placeholder Paid Member')
    expect(paid.getByText('Auto-pay trial')).toBeInTheDocument()
    expect(paid.getByText('First payment taken')).toBeInTheDocument()
    expect(paid.getByText('Within 48 h of first payment — refund by hand if asked')).toBeInTheDocument()
    expect(paid.getByText('Cancelled')).toBeInTheDocument()
    expect(paid.getByText('UPI AutoPay')).toBeInTheDocument()
    expect(paid.getByText('5 Feb 2027, 11:30 IST')).toBeInTheDocument()
    expect(paid.getByText('6 Feb 2027, 07:30 IST')).toBeInTheDocument()
    expect(paid.getByText(/Paid · ₹499/)).toBeInTheDocument()
    expect(paid.queryByRole('button')).not.toBeInTheDocument()

    const running = rowOf('Placeholder Running Member')
    expect(running.getByText('Running · 23 days left')).toBeInTheDocument()
    expect(running.getByText('Approved')).toBeInTheDocument()
    expect(running.getByText('Not reported yet')).toBeInTheDocument()
    expect(running.getByText('Not taken yet')).toBeInTheDocument()
    expect(running.getByText('On')).toBeInTheDocument()
    expect(running.queryByText(/Within 48 h/)).not.toBeInTheDocument()
    expect(running.queryByRole('button', { name: 'Extend' })).not.toBeInTheDocument()
    expect(running.queryByRole('button', { name: /End/ })).not.toBeInTheDocument()
    expect(running.getByText(/can’t be extended or ended here/)).toBeInTheDocument()

    const old = rowOf('Placeholder Old Terms Member')
    expect(old.getByText('No-payment trial (old terms)')).toBeInTheDocument()
    expect(old.getByText('Running · 42 days left')).toBeInTheDocument()
    expect(old.getAllByRole('button').length).toBeGreaterThan(0)
    expect(old.queryByText('Mandate')).not.toBeInTheDocument()
  })

  it('never marks a payment while the 48-hour refund is off, and has no refund button', async () => {
    await renderPage()
    expect(screen.queryByText(/Within 48 h of first payment/)).not.toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Free trials' })).queryByRole('button', { name: /refund/i })).not.toBeInTheDocument()
  })

  it('marks a first payment taken after auto-renew was turned off, with the 48-hour refund off too, and no refund button (owner 13 Dec)', async () => {
    const chargedRow: AdminTrialRow = {
      ...paidRow,
      subjectName: 'Placeholder Charged Member',
      // Turned off on 4 Feb 2027; the first payment still went through on 5 Feb.
      checkout: checkout({ status: 'cancelled', cancelledAt: '2027-02-04T10:00:00.000Z', nextChargeAt: '2027-03-05T04:30:00.000Z' }),
    }
    mocks.listTrialsForAdmin.mockResolvedValue([chargedRow, paidRow, runningRow])
    await renderPage()
    const charged = rowOf('Placeholder Charged Member')
    expect(charged.getByText('Charged after auto-renew was turned off')).toBeInTheDocument()
    expect(charged.queryByText(/Within 48 h/)).not.toBeInTheDocument()
    expect(charged.queryByRole('button')).not.toBeInTheDocument()
    expect(rowOf('Placeholder Paid Member').queryByText('Charged after auto-renew was turned off')).not.toBeInTheDocument()
    expect(rowOf('Placeholder Running Member').queryByText('Charged after auto-renew was turned off')).not.toBeInTheDocument()
  })

  it('filters by trial type and keeps the subscription status filter in the links', async () => {
    mocks.listTrialsForAdmin.mockResolvedValue([])
    await renderPage({ trials: 'auto-pay', status: 'active' })
    expect(mocks.listTrialsForAdmin).toHaveBeenCalledWith(200, { terms: 'mandate' })
    const filters = within(screen.getByRole('navigation', { name: 'Filter free trials by type' }))
    expect(filters.getAllByRole('link').map((link) => link.textContent)).toEqual(['All trials', 'Auto-pay', 'No-payment'])
    expect(filters.getByRole('link', { name: 'Auto-pay' })).toHaveAttribute('aria-current', 'true')
    expect(filters.getByRole('link', { name: 'No-payment' })).toHaveAttribute('href', '/admin/billing?status=active&trials=no-payment')
    expect(filters.getByRole('link', { name: 'All trials' })).toHaveAttribute('href', '/admin/billing?status=active')
    const statuses = within(screen.getByRole('navigation', { name: 'Filter subscriptions by status' }))
    expect(statuses.getByRole('link', { name: 'All' })).toHaveAttribute('href', '/admin/billing?trials=auto-pay')
    expect(screen.getByText('No trials of this type')).toBeInTheDocument()
  })

  it('reads an unknown type as every trial', async () => {
    await renderPage({ trials: 'everything' })
    expect(mocks.listTrialsForAdmin).toHaveBeenCalledWith(200, { terms: null })
  })
})

function attentionItem(overrides: Partial<NeedsAttentionItem> = {}): NeedsAttentionItem {
  return {
    key: 'payment_late:55555555-5555-4555-8555-555555555555:2027-01-10', kind: 'payment_late', subject: { kind: 'profile', profileId: MEMBER },
    subjectName: 'Placeholder Late Member', subjectHref: `/admin/users/${MEMBER}`, planCode: 'creator_pro', interval: 'month', amountMinor: 9900,
    at: '2027-01-10T04:30:00.000Z', reason: 'First payment due 10 Jan 2027 not received: 3 days late. No payment has been attempted.',
    checkoutId: '55555555-5555-4555-8555-555555555555', paymentId: null, providerSubscriptionId: 'sns_sub_placeholder', environment: 'production', checked: null,
    ...overrides,
  }
}

describe('Admin › Billing › Needs attention (owner, 31 Dec)', () => {
  function panel() {
    return within(screen.getByRole('heading', { name: /^Needs attention/ }).closest('section')!)
  }

  it('lists each open item with who, plan, amount, date and reason, and a Mark as checked button', async () => {
    mocks.listNeedsAttention.mockResolvedValue({
      open: [
        attentionItem(),
        attentionItem({
          key: 'mandate_not_cancelled:99999999-9999-4999-8999-999999999999', kind: 'mandate_not_cancelled', subject: { kind: 'company', companyId: COMPANY },
          subjectName: 'Placeholder Org', subjectHref: '/admin/organizations', planCode: 'organization_pro', interval: 'year', amountMinor: 499900, environment: 'sandbox',
          reason: 'A new auto-pay was set aside because the earlier payment went through, but cancelling it at Cashfree failed (once).',
        }),
      ],
      checked: [],
    })
    await renderPage()
    expect(panel().getByRole('heading', { name: 'Needs attention (2)' })).toBeInTheDocument()
    const list = within(screen.getByRole('list', { name: 'Billing items that need attention' }))
    const late = within(list.getByRole('link', { name: 'Placeholder Late Member' }).closest('li')!)
    expect(list.getByRole('link', { name: 'Placeholder Late Member' })).toHaveAttribute('href', `/admin/users/${MEMBER}`)
    expect(late.getByText('Creator Pro monthly')).toBeInTheDocument()
    expect(late.getByText('Payment late')).toBeInTheDocument()
    expect(late.getByText('₹99')).toBeInTheDocument()
    expect(late.getByText('10 Jan 2027')).toBeInTheDocument()
    expect(late.getByText(/not received: 3 days late/)).toBeInTheDocument()
    expect(late.getByRole('button', { name: 'Mark as checked: Payment late · Placeholder Late Member' })).toBeInTheDocument()
    const organization = within(list.getByRole('link', { name: 'Placeholder Org' }).closest('li')!)
    expect(list.getByRole('link', { name: 'Placeholder Org' })).toHaveAttribute('href', '/admin/organizations')
    expect(organization.getByText('New auto-pay not cancelled')).toBeInTheDocument()
    expect(organization.getByText('Sandbox')).toBeInTheDocument()
    expect(organization.getByText('Organization Pro yearly')).toBeInTheDocument()
  })

  it('shows checked items apart, with who checked them and no button', async () => {
    mocks.listNeedsAttention.mockResolvedValue({ open: [], checked: [attentionItem({ checked: { at: '2027-01-12T05:00:00.000Z', byName: 'Placeholder Admin' } })] })
    await renderPage()
    expect(panel().getByText('Nothing needs attention')).toBeInTheDocument()
    expect(panel().getByText('Checked (1)')).toBeInTheDocument()
    const checked = within(screen.getByRole('list', { name: 'Billing items marked as checked' }))
    expect(checked.getByText(/by Placeholder Admin/)).toBeInTheDocument()
    expect(checked.queryByRole('button')).not.toBeInTheDocument()
  })

  it('says so when the list cannot be read, and the rest of the page still renders', async () => {
    mocks.listNeedsAttention.mockRejectedValue(new Error('database down'))
    await renderPage()
    expect(panel().getByText('The list could not be loaded')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Free trials from 1 Jan 2027' })).toBeInTheDocument()
  })
})
