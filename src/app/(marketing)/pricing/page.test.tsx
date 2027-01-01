import { readFileSync } from 'node:fs'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listActivePrices: vi.fn(),
  getVerifiedUser: vi.fn(),
  // Founding Member card (owner, 29 Dec 2026): hidden unless a test says otherwise.
  foundingCard: vi.fn(async (): Promise<unknown> => ({ visible: false })),
}))

vi.mock('@/features/billing/subscription-repository', () => ({ subscriptionRepository: { listActivePrices: mocks.listActivePrices } }))
vi.mock('@/features/auth/queries', () => ({ getVerifiedUser: mocks.getVerifiedUser }))
vi.mock('@/features/billing/founding-member-repository', () => ({ createFoundingMemberRepository: () => ({ card: mocks.foundingCard }) }))
// Round 14 (3.8): prices go through Next's data cache, which only exists inside a Next server.
// Pass straight through so every render reads the mocked repository (cache: plan-price-cache.test.ts).
vi.mock('next/cache', () => ({
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
  revalidateTag: vi.fn(),
}))

import PricingPage from './page'

const PRICES = [
  { id: 'c1', planCode: 'creator_pro', interval: 'month', amountMinor: 9900, currency: 'INR', active: true },
  { id: 'c2', planCode: 'creator_pro', interval: 'year', amountMinor: 99900, currency: 'INR', active: true },
  { id: 'o1', planCode: 'organization_pro', interval: 'month', amountMinor: 199900, currency: 'INR', active: true },
  { id: 'o2', planCode: 'organization_pro', interval: 'half_year', amountMinor: 1000000, currency: 'INR', active: true },
  { id: 'o3', planCode: 'organization_pro', interval: 'year', amountMinor: 1499900, currency: 'INR', active: true },
]

function card(name: string) {
  return screen.getByRole('heading', { level: 2, name }).closest('article') as HTMLElement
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
  mocks.listActivePrices.mockResolvedValue(PRICES)
  mocks.getVerifiedUser.mockResolvedValue(null)
  mocks.foundingCard.mockResolvedValue({ visible: false })
})

describe('/pricing (public checkout page for the payment gateway)', () => {
  it('shows the real plan prices from the database in rupees', async () => {
    render(await PricingPage())

    expect(screen.getByRole('heading', { level: 1, name: 'Plans and prices' })).toBeVisible()
    expect(card('Sea N Shore Member')).toHaveTextContent('FREE')
    expect(card('Creator Pro')).toHaveTextContent('₹99 / month')
    expect(card('Creator Pro')).toHaveTextContent('or ₹999 / year — save ₹189')
    expect(card('Creator Pro')).not.toHaveTextContent('6 months')
    expect(card('Organization Pro')).toHaveTextContent('₹1,999 / month')
    expect(card('Organization Pro')).toHaveTextContent('or ₹10,000 / 6 months — save ₹1,994')
    expect(card('Organization Pro')).toHaveTextContent('or ₹14,999 / year — save ₹8,989')
    expect(within(card('Organization Pro')).getByText('or ₹10,000 / 6 months — save ₹1,994').compareDocumentPosition(within(card('Organization Pro')).getByText('or ₹14,999 / year — save ₹8,989'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(screen.getByText(/renew automatically each month, six months or year/)).toBeInTheDocument()
    expect(card('Creator Pro')).toHaveTextContent('Post Jobs')
    expect(card('Organization Pro')).toHaveTextContent('Multiple admins')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(mocks.listActivePrices).toHaveBeenCalledTimes(1)
  })

  it('shows the free-trial badges and note on both paid plans', async () => {
    render(await PricingPage())

    expect(within(card('Creator Pro')).getByText('3 months free')).toHaveClass('rounded-full', 'bg-teal-50', 'text-teal-800')
    expect(within(card('Organization Pro')).getByText('2 months free')).toHaveClass('rounded-full', 'bg-white/15', 'text-white')
    expect(within(card('Creator Pro')).getByText('Start with a free trial, no payment details needed.')).toBeInTheDocument()
    expect(within(card('Organization Pro')).getByText('Start with a free trial, no payment details needed.')).toBeInTheDocument()
    expect(within(card('Organization Pro')).getByText('Renews automatically. Cancel auto-renew any time.')).toBeInTheDocument()
    expect(within(card('Sea N Shore Member')).queryByText(/months free/)).not.toBeInTheDocument()
  })

  it('offers "Sign in to buy" and "Create free account" to signed-out visitors', async () => {
    render(await PricingPage())

    expect(within(card('Sea N Shore Member')).getByRole('link', { name: 'Create free account' })).toHaveAttribute('href', '/auth/sign-up')
    expect(within(card('Creator Pro')).getByRole('link', { name: 'Sign in to buy' })).toHaveAttribute('href', '/auth/sign-in')
    expect(within(card('Organization Pro')).getByRole('link', { name: 'Sign in to buy' })).toHaveAttribute('href', '/auth/sign-in')
  })

  it('sends signed-in members straight to checkout', async () => {
    mocks.getVerifiedUser.mockResolvedValue({ id: 'user-1' })
    render(await PricingPage())

    expect(within(card('Creator Pro')).getByRole('link', { name: 'Get Creator Pro' })).toHaveAttribute('href', '/settings/billing?plan=creator_pro#creator-pro')
    expect(within(card('Organization Pro')).getByRole('link', { name: 'Get Organization Pro' }))
      .toHaveAttribute('href', '/settings/billing?plan=organization_pro#organization-pro')
    expect(screen.queryByRole('link', { name: 'Sign in to buy' })).not.toBeInTheDocument()
  })

  it('explains paid events and courses, Cashfree and links the refund and delivery policies', async () => {
    render(await PricingPage())

    expect(screen.getByRole('heading', { name: 'Paid events and courses' })).toBeVisible()
    expect(screen.getByText(/Event organisers and trainers set their own prices in Indian rupees \(INR\)/)).toBeVisible()
    expect(screen.getByText(/processed securely by our payment gateway, Cashfree Payments/)).toBeVisible()
    expect(screen.getByRole('link', { name: /Refund & cancellation policy/ })).toHaveAttribute('href', '/refunds')
    expect(screen.getByRole('link', { name: /Shipping & delivery policy/ })).toHaveAttribute('href', '/shipping')
    expect(screen.getByText(/Sea N Shore is operated by Beaufort Marine Services LLP · Navi Mumbai, India/)).toBeVisible()
  })

  it('still renders, with clear fallback text, when the database cannot be reached', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.listActivePrices.mockRejectedValue(new Error('connect ECONNREFUSED'))
    mocks.getVerifiedUser.mockRejectedValue(new Error('auth down'))
    render(await PricingPage())

    expect(screen.getByRole('status')).toHaveTextContent('Current plan prices could not be loaded just now. Refresh this page in a minute.')
    expect(card('Creator Pro')).toHaveTextContent('Price shown before you pay')
    expect(card('Organization Pro')).toHaveTextContent('Price shown before you pay')
    expect(card('Creator Pro')).toHaveTextContent('3 months free')
    expect(card('Organization Pro')).toHaveTextContent('2 months free')
    expect(screen.getAllByRole('link', { name: 'Sign in to buy' })).toHaveLength(2)
    error.mockRestore()
  })

  it('is public: it never requires sign-in', () => {
    const source = readFileSync('src/app/(marketing)/pricing/page.tsx', 'utf8')
    expect(source).not.toMatch(/require(Aws)?User/)
    expect(source).toContain('PlanCards')
  })
})

describe('/pricing trial wording switches at 1 Jan 2027 00:00 IST (auto-pay trials, PR 4)', () => {
  it('shows today’s badges until 23:59 IST on 31 Dec 2026 and the one-month auto-pay trial from midnight, on the next request', async () => {
    vi.setSystemTime(new Date('2026-12-31T18:29:00.000Z'))
    render(await PricingPage())
    expect(card('Creator Pro')).toHaveTextContent('3 months free')
    cleanup()

    vi.setSystemTime(new Date('2026-12-31T18:30:00.000Z'))
    render(await PricingPage())
    expect(within(card('Creator Pro')).getByText('1 month free')).toHaveClass('rounded-full')
    expect(within(card('Organization Pro')).getByText('1 month free')).toBeInTheDocument()
    expect(within(card('Creator Pro')).getByText('Start with a 1-month free trial. Auto-pay is set up at checkout; turn it off at least 2 days before the trial ends and you pay nothing.')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(/no payment details|[23] months free/i)
  })
})

describe('/pricing: Founding Member card (owner, 29 Dec 2026)', () => {
  const ENDS_AT = '2027-03-31T18:29:00.000Z' // 31 March 2027, 11:59 PM India time (the default last date)
  const OPEN = { visible: true, status: 'open', seatLimit: 10, seatsLeft: 7, endsAt: ENDS_AT }
  const RETURN = '/settings/billing?plan=founding_member#founding-member'
  const founding = () => screen.getByRole('region', { name: 'Founding Member' })

  it('is not shown while the switch is off (or the setting cannot be read)', async () => {
    render(await PricingPage())
    expect(screen.queryByRole('heading', { name: 'Founding Member' })).toBeNull()
    expect(mocks.foundingCard).toHaveBeenCalledWith(null, expect.any(Date))
  })

  it('shows the price, what it gives and the real places left, next to Creator Pro as it is', async () => {
    mocks.foundingCard.mockResolvedValue(OPEN)
    render(await PricingPage())
    expect(founding()).toHaveTextContent('₹50,000')
    expect(founding()).toHaveTextContent('once · GST included')
    expect(founding()).toHaveTextContent('Creator Pro for life')
    expect(founding()).toHaveTextContent('Founding Member badge')
    expect(founding()).toHaveTextContent('Full refund if you ask within 7 days')
    expect(founding()).toHaveTextContent('7 of 10 places left')
    // The last date from the Admin setting, in India time.
    expect(founding()).toHaveTextContent('Available until 31 March 2027')
    expect(card('Creator Pro')).toHaveTextContent('₹99 / month')
    expect(card('Creator Pro')).toHaveTextContent('or ₹999 / year')
  })

  it('lets signed-out visitors see it and brings them back to the plan after sign-in or sign-up', async () => {
    mocks.foundingCard.mockResolvedValue(OPEN)
    render(await PricingPage())
    const next = encodeURIComponent(RETURN)
    expect(within(founding()).getByRole('link', { name: 'Sign in to buy' })).toHaveAttribute('href', `/auth/sign-in?next=${next}`)
    expect(within(founding()).getByRole('link', { name: 'Create a free account' })).toHaveAttribute('href', `/auth/sign-up?next=${next}`)
  })

  it('sends signed-in members to the checkout in Plan & billing', async () => {
    mocks.getVerifiedUser.mockResolvedValue({ id: 'user-1' })
    mocks.foundingCard.mockResolvedValue(OPEN)
    render(await PricingPage())
    expect(mocks.foundingCard).toHaveBeenCalledWith('user-1', expect.any(Date))
    expect(within(founding()).getByRole('link', { name: 'Become a Founding Member' })).toHaveAttribute('href', RETURN)
  })

  it('says Sold out with no buy button when every place is taken', async () => {
    mocks.foundingCard.mockResolvedValue({ ...OPEN, status: 'sold_out', seatsLeft: 0 })
    render(await PricingPage())
    expect(founding()).toHaveTextContent('Sold out')
    expect(within(founding()).queryByRole('link')).toBeNull()
    expect(within(founding()).queryByRole('button')).toBeNull()
  })

  it('shows a buyer a link to their own plan', async () => {
    mocks.getVerifiedUser.mockResolvedValue({ id: 'user-1' })
    mocks.foundingCard.mockResolvedValue({ ...OPEN, status: 'member', order: null })
    render(await PricingPage())
    expect(founding()).toHaveTextContent('Your plan')
    expect(within(founding()).getByRole('link', { name: 'See your Founding Member plan' })).toHaveAttribute('href', RETURN)
  })
})
