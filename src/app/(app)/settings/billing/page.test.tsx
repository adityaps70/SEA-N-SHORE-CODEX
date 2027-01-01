import { existsSync, readFileSync } from 'node:fs'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildPlanBillingView } from '@/features/billing/billing-view'
import { testPrice } from '@/features/billing/testing/memory-billing-store'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  getAccessContext: vi.fn(),
  listUserOrganizations: vi.fn(),
  getUserOrganizationState: vi.fn(),
  loadPlanBillingView: vi.fn(),
  loadCheckoutNotice: vi.fn(),
  listActivePrices: vi.fn(),
  // Round H (H7): Payment history (default: no payments).
  listForProfile: vi.fn(async () => [] as unknown[]),
  // Founding Member card (owner, 29 Dec 2026): hidden unless a test says otherwise.
  foundingCard: vi.fn(async (): Promise<unknown> => ({ visible: false })),
  startFounding: vi.fn(),
  refundFounding: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/features/access/server', () => ({ getAccessContext: mocks.getAccessContext }))
vi.mock('@/features/organizations/repository', () => ({
  organizationRepository: { listUserOrganizations: mocks.listUserOrganizations, getUserOrganizationState: mocks.getUserOrganizationState },
}))
vi.mock('@/features/billing/page-data', () => ({ loadPlanBillingView: mocks.loadPlanBillingView, loadCheckoutNotice: mocks.loadCheckoutNotice }))
vi.mock('@/features/billing/subscription-repository', () => ({ subscriptionRepository: { listActivePrices: mocks.listActivePrices } }))
vi.mock('@/features/billing/payment-history', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/billing/payment-history')>()),
  paymentHistoryRepository: { listForProfile: mocks.listForProfile },
}))
vi.mock('@/features/billing/founding-member-repository', () => ({ createFoundingMemberRepository: () => ({ card: mocks.foundingCard }) }))
vi.mock('@/features/billing/founding-member-actions', () => ({
  startFoundingMemberCheckoutAction: mocks.startFounding,
  confirmFoundingMemberPaymentAction: vi.fn(),
  requestFoundingMemberRefundAction: mocks.refundFounding,
}))
vi.mock('@/features/payments/provider', () => ({ getGatewayByName: async () => ({ name: 'cashfree' }) }))
vi.mock('@/features/billing/actions', () => ({
  startPlanCheckoutAction: vi.fn(),
  checkPlanCheckoutAction: vi.fn(),
  cancelAutoRenewAction: vi.fn(),
}))

import BillingSettingsPage from './page'

const OCEANIC = { id: '11111111-1111-4111-8111-111111111111', slug: 'oceanic-ship-management', name: 'Oceanic Ship Management', verified: true, role: 'owner' }
const HARBOUR = { id: '22222222-2222-4222-8222-222222222222', slug: 'harbour-crew', name: 'Harbour Crew Services', verified: true, role: 'administrator' }

const prices = [
  testPrice(),
  testPrice({ id: 'y', interval: 'year', amountMinor: 100000 }),
  testPrice({ id: 'om', planCode: 'organization_pro', amountMinor: 500000 }),
  testPrice({ id: 'oy', planCode: 'organization_pro', interval: 'year', amountMinor: 5000000 }),
]

const freeCreatorView = buildPlanBillingView({
  plan: 'creator_pro',
  billing: { access: null, accessIsCurrent: false, checkout: null, pendingCheckout: null, payments: [], trial: null },
  prices,
  configured: true,
  now: new Date('2026-12-13T06:30:00.000Z'),
})

function access(memberships: Array<{ companyId: string; role: string; plan?: string; verified?: boolean }>) {
  return {
    personalPlan: 'free',
    personalEntitlements: [],
    verifications: [],
    organizationMemberships: memberships.map((entry) => ({ plan: 'free', verified: true, entitlements: [], ...entry })),
    accountActive: true,
  }
}

function params(plan?: string) {
  return Promise.resolve(plan ? { plan } : {})
}

/** Top-level sections in page order, by their accessible name. */
function sectionOrder() {
  // Round H (H8): the page no longer draws its own <main> (the app layout's MemberChrome does), so look at every top-level section.
  const sections = Array.from(document.body.querySelectorAll('section')).filter((section) => !section.parentElement?.closest('section'))
  return sections.map((section) => {
    const labelledBy = section.getAttribute('aria-labelledby')
    return (labelledBy ? document.getElementById(labelledBy)?.textContent : section.querySelector('h2')?.textContent) ?? ''
  })
}

// Auto-pay free trials (PR 4): the trial wording follows the date (1 Jan 2027 00:00 IST); these tests describe the
// offer before it unless they set another time.
const BEFORE_SWITCH = new Date('2026-12-13T06:30:00.000Z')
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(BEFORE_SWITCH)
  vi.clearAllMocks()
  mocks.requireAwsUser.mockResolvedValue({ id: 'user-1' })
  mocks.loadPlanBillingView.mockResolvedValue(freeCreatorView)
  mocks.loadCheckoutNotice.mockResolvedValue(null)
  mocks.listActivePrices.mockResolvedValue(prices)
  mocks.getUserOrganizationState.mockResolvedValue({ kind: 'none' })
  mocks.getAccessContext.mockResolvedValue(access([{ companyId: OCEANIC.id, role: 'owner' }]))
  mocks.listUserOrganizations.mockResolvedValue([OCEANIC])
  mocks.foundingCard.mockResolvedValue({ visible: false })
})

describe('billing settings surface', () => {
  it('shows plan status without pretending checkout is configured', () => {
    const path = 'src/app/(app)/settings/billing/page.tsx'
    expect(existsSync(path)).toBe(true)
    const page = readFileSync(path, 'utf8')

    expect(page).toContain('Membership & billing')
    expect(page).toContain('Creator Pro')
    expect(page).toContain('Organization Pro')
    expect(page).toContain('getAccessContext')
    expect(page).toContain('payment provider')
    expect(page).toContain('/plans')
  })

  it('links Settings to membership and billing', () => {
    const settings = readFileSync('src/app/(app)/settings/page.tsx', 'utf8')
    expect(settings).toContain('/settings/billing')
    expect(settings).toContain('Membership & billing')
  })
})

describe('/settings/billing order by ?plan', () => {
  it('?plan=organization_pro puts the organizations first and keeps Creator Pro collapsed until asked', async () => {
    render(await BillingSettingsPage({ searchParams: params('organization_pro') }))

    const order = sectionOrder()
    expect(order[0]).toBe('Organization Pro')
    // Round H (H7): the personal card is headed by the plan the member is on ("Free plan"), not "Creator Pro".
    expect(order[1]).toBe('Free plan')
    const organizations = screen.getByRole('list', { name: 'Organizations you manage' })
    expect(within(organizations).getByText('Oceanic Ship Management')).toBeInTheDocument()
    expect(within(organizations).getByText('Free plan')).toBeInTheDocument()
    expect(within(organizations).getByRole('link', { name: 'Upgrade Oceanic Ship Management to Organization Pro' }))
      .toHaveAttribute('href', `/settings/billing/organizations/${OCEANIC.id}?plan=organization_pro#organization-pro`)
    expect(screen.getByText('₹5,000 per month or ₹50,000 per year')).toBeInTheDocument()

    // No personal checkout until the member asks for it.
    expect(screen.queryByRole('group', { name: /How often do you want to pay/ })).not.toBeInTheDocument()
    const getCreator = screen.getByRole('button', { name: 'Get Creator Pro' })
    expect(getCreator).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(getCreator)
    // A member who never had a trial sees the free-trial offer first, then the paid plans.
    expect(screen.getByRole('heading', { level: 3, name: 'Try Creator Pro free for 3 months' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start free trial — 3 months of Creator Pro' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3, name: 'Or choose a paid plan now' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: /How often do you want to pay/ })).toBeInTheDocument()
  })

  it('lists every organization the member manages with its plan and next step', async () => {
    mocks.getAccessContext.mockResolvedValue(access([
      { companyId: OCEANIC.id, role: 'owner' },
      { companyId: HARBOUR.id, role: 'administrator', plan: 'organization_pro' },
    ]))
    mocks.listUserOrganizations.mockResolvedValue([OCEANIC, HARBOUR])
    render(await BillingSettingsPage({ searchParams: params('organization_pro') }))

    const [oceanic, harbour] = within(screen.getByRole('list', { name: 'Organizations you manage' })).getAllByRole('listitem')
    expect(oceanic).toHaveTextContent('Owner·Free plan')
    expect(within(oceanic!).getByRole('link', { name: /Upgrade Oceanic Ship Management/ })).toBeInTheDocument()
    expect(harbour).toHaveTextContent('Administrator·Organization Pro')
    expect(within(harbour!).getByRole('link', { name: /Manage the Organization Pro plan of Harbour Crew Services/ }))
      .toHaveAttribute('href', `/settings/billing/organizations/${HARBOUR.id}`)
  })

  it('?plan=creator_pro keeps today’s behaviour: Creator Pro checkout first', async () => {
    render(await BillingSettingsPage({ searchParams: params('creator_pro') }))

    const order = sectionOrder()
    // Round H (H7): headed "Free plan" (the plan the member is on); the panel itself offers Creator Pro.
    expect(order[0]).toBe('Free plan')
    expect(order[order.length - 2]).toBe('Organization Pro')
    expect(screen.getByRole('group', { name: /How often do you want to pay/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Get Creator Pro' })).not.toBeInTheDocument()
  })

  it('lists payments with their tax invoice or payment receipt (Round H, H7)', async () => {
    mocks.listForProfile.mockResolvedValueOnce([
      { id: 'o1', kind: 'course', at: '2026-09-01T06:30:00.000Z', item: 'Course · Ballast basics', amountMinor: 49900, currency: 'INR', status: 'paid', invoiceId: '44444444-4444-4444-8444-444444444444', invoiceNumber: 'SNS/26-27/000001', creditNoteId: null, creditNoteNumber: null },
      { id: '55555555-5555-4555-8555-555555555555', kind: 'event', at: '2026-10-01T06:30:00.000Z', item: 'Event ticket · Placeholder Summit', amountMinor: 150000, currency: 'INR', status: 'paid', invoiceId: null, invoiceNumber: null, creditNoteId: null, creditNoteNumber: null },
    ])
    render(await BillingSettingsPage({ searchParams: params() }))
    const history = screen.getByRole('region', { name: 'Payment history' })
    expect(mocks.listForProfile).toHaveBeenCalledWith('user-1')
    expect(within(history).getByText('Course · Ballast basics')).toBeInTheDocument()
    expect(within(history).getByText('₹499')).toBeInTheDocument()
    expect(within(history).getByRole('link', { name: /Tax invoice SNS\/26-27\/000001 \(PDF\)/ })).toHaveAttribute('href', '/api/learn/invoices/44444444-4444-4444-8444-444444444444')
    expect(within(history).getByRole('link', { name: /Payment receipt \(PDF\), Event ticket · Placeholder Summit/ })).toHaveAttribute('href', '/api/billing/receipts/event/55555555-5555-4555-8555-555555555555')
  })

  it('says so when payments cannot be read, and still renders the page (Round H, H7)', async () => {
    mocks.listForProfile.mockRejectedValueOnce(new Error('database down'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(await BillingSettingsPage({ searchParams: params() }))
    expect(within(screen.getByRole('region', { name: 'Payment history' })).getByRole('status')).toHaveTextContent('can’t be shown right now')
  })

  it('mentions both free trials, from the plan constants, as Pricing does (Round H, H7)', async () => {
    render(await BillingSettingsPage({ searchParams: params() }))
    expect(screen.getByText('Try Creator Pro free for 3 months. No payment details needed.')).toBeInTheDocument()
    expect(screen.getByText('Try Organization Pro free for 2 months. No payment details needed.')).toBeInTheDocument()
    // Not subscribed: no badge that reads like a free Creator Pro.
    expect(document.getElementById('creator-pro')).not.toHaveTextContent(/Creator Pro\s*Free plan/)
  })

  it('without ?plan shows both as summaries when the member has an organization', async () => {
    render(await BillingSettingsPage({ searchParams: params() }))

    expect(screen.getByRole('button', { name: 'Get Creator Pro' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: /How often do you want to pay/ })).not.toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Organizations you manage' })).toBeInTheDocument()
  })

  it('gives phones a page bar and still shows the membership plan and its status (hidden from the phone profile page)', async () => {
    render(await BillingSettingsPage({ searchParams: params() }))

    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/settings')
    expect(screen.getByRole('heading', { name: 'Membership & billing' }).closest('header')).toHaveClass('max-md:hidden')
    const personal = document.getElementById('creator-pro') as HTMLElement
    expect(personal).not.toBeNull()
    expect(personal.closest('.max-md\\:hidden')).toBeNull()
    // Round H (H7): "Free plan" heads the card; Creator Pro is what it offers.
    expect(within(personal).getByText(freeCreatorView.headline)).toBeInTheDocument()
    expect(within(personal).getByRole('button', { name: 'Get Creator Pro' })).toBeInTheDocument()
    expect(within(personal).getByText(freeCreatorView.statusLabel)).toBeInTheDocument()
  })

  it('without ?plan opens Creator Pro for a member with no organization and offers to create one', async () => {
    mocks.getAccessContext.mockResolvedValue(access([]))
    mocks.listUserOrganizations.mockResolvedValue([])
    render(await BillingSettingsPage({ searchParams: params() }))

    expect(screen.getByRole('group', { name: /How often do you want to pay/ })).toBeInTheDocument()
    const organization = screen.getByRole('region', { name: 'Organization Pro' })
    expect(within(organization).getByText(/Organization Pro is bought for an organization page/)).toBeInTheDocument()
    expect(within(organization).getByRole('link', { name: 'Create an organization page' })).toHaveAttribute('href', '/organizations?register=1#register-organization')
  })

  it('explains verification when the organization is still being verified', async () => {
    mocks.getAccessContext.mockResolvedValue(access([]))
    mocks.listUserOrganizations.mockResolvedValue([])
    mocks.getUserOrganizationState.mockResolvedValue({
      kind: 'application', applicationId: 'a1', status: 'pending', submittedAt: '', updatedAt: '', adminReviewNote: null,
      company: { id: 'c9', slug: 'blue-anchor', name: 'Blue Anchor Marine', verified: false }, membership: null,
    })
    render(await BillingSettingsPage({ searchParams: params('organization_pro') }))

    const organization = screen.getByRole('region', { name: 'Organization Pro' })
    expect(within(organization).getByText('Blue Anchor Marine isn’t verified yet')).toBeInTheDocument()
    expect(within(organization).getByRole('link', { name: 'View verification status' })).toHaveAttribute('href', '/organizations#your-pages')
    expect(screen.getByRole('button', { name: 'Get Creator Pro' })).toBeInTheDocument()
  })

  it('shows a clear message when the organizations cannot be loaded', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.listUserOrganizations.mockRejectedValue(new Error('db down'))
    render(await BillingSettingsPage({ searchParams: params('organization_pro') }))

    expect(screen.getByRole('alert')).toHaveTextContent('We couldn’t load your organizations just now.')
    error.mockRestore()
  })
})

describe('Membership & billing from 1 Jan 2027 (auto-pay trials, PR 4)', () => {
  it('words both trial offers as the one-month auto-pay trial', async () => {
    vi.setSystemTime(new Date('2027-01-09T04:30:00.000Z'))
    mocks.loadPlanBillingView.mockResolvedValue(buildPlanBillingView({
      plan: 'creator_pro',
      billing: { access: null, accessIsCurrent: false, checkout: null, pendingCheckout: null, payments: [], trial: null },
      prices,
      configured: true,
      now: new Date('2027-01-09T04:30:00.000Z'),
      offer: { kind: 'mandate', endsAt: new Date('2027-02-09T04:30:00.000Z') },
    }))
    render(await BillingSettingsPage({ searchParams: params() }))
    expect(screen.getByText('Try Creator Pro free for 1 month. Auto-pay is set up at checkout; turn it off at least 2 days before the trial ends and you pay nothing.')).toBeInTheDocument()
    expect(screen.getByText('Try Organization Pro free for 1 month. Auto-pay is set up at checkout; turn it off at least 2 days before the trial ends and you pay nothing.')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/no payment details|[23] months free/i)
    cleanup()

    render(await BillingSettingsPage({ searchParams: params('creator_pro') }))
    expect(screen.getByRole('button', { name: 'Start your 1-month free trial' })).toBeInTheDocument()
  })
})

describe('Plan & billing: Founding Member card (owner, 29 Dec 2026)', () => {
  const ENDS_AT = '2027-03-31T18:29:00.000Z' // 31 March 2027, 11:59 PM India time (the default last date)
  const OPEN = { visible: true, status: 'open', seatLimit: 10, seatsLeft: 3, endsAt: ENDS_AT }
  const founding = () => screen.getByRole('region', { name: 'Founding Member' })

  it('is not shown while the switch is off', async () => {
    render(await BillingSettingsPage({ searchParams: params() }))
    expect(screen.queryByRole('region', { name: 'Founding Member' })).toBeNull()
  })

  it('shows the terms with a box to tick; Pay stays off until it is ticked', async () => {
    mocks.foundingCard.mockResolvedValue(OPEN)
    render(await BillingSettingsPage({ searchParams: params('founding_member') }))
    expect(founding()).toHaveTextContent('3 of 10 places left')
    expect(founding()).toHaveTextContent('Available until 31 March 2027')
    // The terms are approved (2027-01-v1): no draft note.
    expect(founding()).not.toHaveTextContent('Draft wording')
    expect(within(founding()).getByRole('group', { name: 'Billing details' })).toBeInTheDocument()
    expect(within(founding()).getByRole('button', { name: 'Accept the terms to continue' })).toBeDisabled()

    fireEvent.click(within(founding()).getByRole('checkbox'))
    expect(within(founding()).getByRole('button', { name: 'Pay ₹50,000 and become a Founding Member' })).toBeEnabled()
    // Asked for by name (?plan=founding_member), it comes before Creator Pro.
    expect(sectionOrder()[0]).toBe('Founding Member')
  })

  const NOTE = 'Your current Creator Pro plan ends when Founding Member starts. Unused time is not refunded. If you later take the 7-day refund, your old plan does not come back.'
  const planNote = () => within(founding()).queryByRole('note', { name: 'Your current plan' })
  const TERMS_LINE = 'If you had another Creator Pro plan before, it does not come back after a refund. You can subscribe again.'

  it('names a yearly member’s plan and its end date above Pay', async () => {
    mocks.foundingCard.mockResolvedValue(OPEN)
    mocks.loadPlanBillingView.mockResolvedValue({
      ...freeCreatorView,
      state: 'active',
      autoPayTrial: null,
      current: { interval: 'year', priceLabel: '₹999 per year', renewsOn: '1 Nov 2027', accessUntil: '1 Nov 2027', paidThrough: '1 Nov 2027', paidUntil: '1 Nov 2027', paymentMethod: 'UPI', autoRenew: true },
    })
    render(await BillingSettingsPage({ searchParams: params('founding_member') }))
    expect(planNote()).toHaveTextContent(NOTE)
    expect(planNote()).toHaveTextContent('Your plan now: Creator Pro yearly, until 1 Nov 2027.')
    expect(within(founding()).getByRole('region', { name: 'Founding Member terms' })).toHaveTextContent(TERMS_LINE)
    // Above the Pay button.
    const pay = within(founding()).getByRole('button', { name: 'Accept the terms to continue' })
    expect(planNote()!.compareDocumentPosition(pay)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('names a trial member’s free trial and the day it ends', async () => {
    mocks.foundingCard.mockResolvedValue(OPEN)
    mocks.loadPlanBillingView.mockResolvedValue({ ...freeCreatorView, state: 'trialing', autoPayTrial: null, trial: { ...freeCreatorView.trial, endsOn: '20 Jan 2027' } })
    render(await BillingSettingsPage({ searchParams: params('founding_member') }))
    expect(planNote()).toHaveTextContent(NOTE)
    expect(planNote()).toHaveTextContent('Your plan now: Creator Pro free trial, until 20 Jan 2027.')
    expect(within(founding()).getByRole('region', { name: 'Founding Member terms' })).toHaveTextContent(TERMS_LINE)
  })

  it('shows no note to a member without a plan', async () => {
    mocks.foundingCard.mockResolvedValue(OPEN)
    render(await BillingSettingsPage({ searchParams: params('founding_member') }))
    expect(planNote()).toBeNull()
    expect(founding()).not.toHaveTextContent('Unused time is not refunded')
    // The terms (the same for everyone) still carry the refund line.
    expect(within(founding()).getByRole('region', { name: 'Founding Member terms' })).toHaveTextContent(TERMS_LINE)
  })

  it('says Sold out with no checkout when every place is taken', async () => {
    mocks.foundingCard.mockResolvedValue({ ...OPEN, status: 'sold_out', seatsLeft: 0 })
    render(await BillingSettingsPage({ searchParams: params() }))
    expect(founding()).toHaveTextContent('Sold out')
    expect(within(founding()).queryByRole('button')).toBeNull()
    expect(within(founding()).queryByRole('checkbox')).toBeNull()
  })

  it('shows a buyer their plan, the invoice and the refund button while the 7 days are open', async () => {
    mocks.foundingCard.mockResolvedValue({
      ...OPEN,
      status: 'member',
      order: {
        id: '33333333-3333-4333-8333-333333333333',
        paidAt: '2027-01-05T06:00:00.000Z',
        accessStarted: true,
        refundable: true,
        refundUntil: '2027-01-12T06:00:00.000Z',
        refundStatus: null,
        invoiceId: '44444444-4444-4444-8444-444444444444',
      },
    })
    render(await BillingSettingsPage({ searchParams: params() }))
    expect(founding()).toHaveTextContent('Your plan')
    expect(founding()).toHaveTextContent('You are a Founding Member since 5 January 2027')
    expect(within(founding()).getByRole('link', { name: 'Download your GST invoice (PDF)' })).toHaveAttribute('href', '/api/learn/invoices/44444444-4444-4444-8444-444444444444')
    expect(sectionOrder()[0]).toBe('Founding Member')

    fireEvent.click(within(founding()).getByRole('button', { name: 'Ask for a full refund (until 12 January 2027)' }))
    expect(founding()).toHaveTextContent('This cannot be undone')
    expect(within(founding()).getByRole('button', { name: 'Keep my plan' })).toBeInTheDocument()
  })

  it('has no refund button once the 7 days have passed', async () => {
    mocks.foundingCard.mockResolvedValue({
      ...OPEN,
      status: 'member',
      order: { id: '33333333-3333-4333-8333-333333333333', paidAt: '2027-01-05T06:00:00.000Z', accessStarted: true, refundable: false, refundUntil: '2027-01-12T06:00:00.000Z', refundStatus: null, invoiceId: null },
    })
    render(await BillingSettingsPage({ searchParams: params() }))
    expect(within(founding()).queryByRole('button', { name: /refund/i })).toBeNull()
  })
})
