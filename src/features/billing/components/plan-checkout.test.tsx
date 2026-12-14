import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  check: vi.fn(),
  cancel: vi.fn(),
  open: vi.fn(),
  refresh: vi.fn(),
  reopen: vi.fn(),
  restart: vi.fn(),
  preview: vi.fn(),
}))

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }))
vi.mock('../actions', () => ({
  startPlanCheckoutAction: mocks.start,
  checkPlanCheckoutAction: mocks.check,
  cancelAutoRenewAction: mocks.cancel,
  reopenPlanCheckoutAction: mocks.reopen,
  restartPlanCheckoutAction: mocks.restart,
  previewPlanCouponAction: mocks.preview,
}))
vi.mock('./subscription-sdk', () => ({ openSubscriptionCheckout: mocks.open }))

import { CancelAutoRenewButton } from './cancel-auto-renew'
import { UnfinishedCheckoutActions } from './plan-change'
import { PlanCheckout } from './plan-checkout'

const base = {
  target: { kind: 'personal' as const },
  planLabel: 'Creator Pro',
  prices: { month: 9900, half_year: null, year: 99900 },
  yearlySavingLabel: 'Save ₹189 a year — 1 month free',
  configured: true,
}

afterEach(() => {
  cleanup()
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('PlanCheckout', () => {
  it('shows a clear "not set up yet" state instead of a broken button', () => {
    render(<PlanCheckout {...base} configured={false} />)
    expect(screen.getByText('Online payment isn’t set up yet')).toBeInTheDocument()
    expect(screen.getByText('Creator Pro: ₹99 per month or ₹999 per year')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Auto-pay not available yet' })).toBeDisabled()
  })

  it('lists every available price, including half-yearly, when payment is not set up', () => {
    render(<PlanCheckout {...base} planLabel="Organization Pro" prices={{ month: 199900, half_year: 1000000, year: 1499900 }} configured={false} />)
    expect(screen.getByText('Organization Pro: ₹1,999 per month, ₹10,000 per 6 months or ₹14,999 per year')).toBeInTheDocument()
  })

  it('says paid plans open soon, without a button, while a trial runs and payment is not set up', () => {
    render(<PlanCheckout {...base} configured={false} trialEndsOn="1 Dec 2026" />)
    expect(screen.getByRole('status')).toHaveTextContent('Paid plans open soon')
    expect(screen.getByText('Your free trial continues until 1 Dec 2026. You’ll be able to choose a paid plan here before it ends; nothing is charged until then.')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.queryByText('Online payment isn’t set up yet')).not.toBeInTheDocument()
  })

  it('shows the same "open soon" note when Cashfree has no auto-pay yet and a trial is running', async () => {
    mocks.start.mockResolvedValueOnce({ ok: false, error: 'Auto-pay isn’t available yet.', reason: 'subscriptions_unavailable' })
    render(<PlanCheckout {...base} trialEndsOn="1 Dec 2026" />)
    fireEvent.click(screen.getByRole('button', { name: /Set up auto-pay/ }))
    expect(await screen.findByText('Paid plans open soon')).toBeInTheDocument()
    expect(screen.getByText(/Your free trial continues until 1 Dec 2026/)).toBeInTheDocument()
    expect(screen.queryByText('Auto-pay isn’t available yet.')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Set up auto-pay/ })).not.toBeInTheDocument()
  })

  it('keeps the plain error when auto-pay is unavailable and no trial is running', async () => {
    mocks.start.mockResolvedValueOnce({ ok: false, error: 'Auto-pay isn’t available yet.', reason: 'subscriptions_unavailable' })
    render(<PlanCheckout {...base} />)
    fireEvent.click(screen.getByRole('button', { name: /Set up auto-pay/ }))
    expect(await screen.findByText('Auto-pay isn’t available yet.')).toBeInTheDocument()
    expect(screen.queryByText('Paid plans open soon')).not.toBeInTheDocument()
  })

  it('offers monthly, half-yearly and yearly in that order when all three have a price', () => {
    render(<PlanCheckout {...base} planLabel="Organization Pro" prices={{ month: 199900, half_year: 1000000, year: 1499900 }} yearlySavingLabel="Save ₹8,989 a year — 4 months free" />)
    expect(screen.getAllByRole('radio').map((radio) => radio.getAttribute('value'))).toEqual(['month', 'half_year', 'year'])
    const halfYearly = screen.getByRole('radio', { name: /Half-yearly/ })
    expect(halfYearly).toHaveAccessibleName(/^Half-yearly\s*₹10,000 per 6 months\s*Save ₹1,994 every 6 months$/)
    fireEvent.click(halfYearly)
    expect(halfYearly).toBeChecked()
    expect(screen.getByRole('button', { name: 'Set up auto-pay · ₹10,000 per 6 months' })).toBeInTheDocument()
    expect(screen.getByText(/₹10,000 is charged every 6 months until you cancel/)).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /Yearly/ })).toHaveAccessibleName(/^Yearly\s*Best value\s*₹14,999 per year\s*Save ₹8,989 a year — 4 months free$/)
  })

  it('lets the member choose monthly or yearly and shows the yearly saving', () => {
    render(<PlanCheckout {...base} defaultInterval="year" />)
    const yearly = screen.getByRole('radio', { name: /Yearly/ })
    expect(yearly).toBeChecked()
    expect(screen.getByText('Save ₹189 a year — 1 month free')).toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /Half-yearly/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Set up auto-pay · ₹999 per year' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: /Monthly/ }))
    expect(screen.getByRole('button', { name: 'Set up auto-pay · ₹99 per month' })).toBeInTheDocument()
    expect(screen.getByText(/₹99 is charged every month until you cancel/)).toBeInTheDocument()
  })

  it('asks for missing contact details, then opens Cashfree and waits for the server to confirm', async () => {
    mocks.start
      .mockResolvedValueOnce({ ok: false, error: 'Our payment partner needs your mobile number and email address.', needsContact: { phone: true, email: false } })
      .mockResolvedValueOnce({ ok: true, checkoutId: 'c1', subscriptionSessionId: 'sub_session_1', mode: 'sandbox' })
    mocks.open.mockResolvedValue({ outcome: 'opened', target: '_blank' })
    mocks.check.mockResolvedValue({ state: 'active', title: 'Creator Pro is active', message: 'Auto-renew is on.' })

    render(<PlanCheckout {...base} defaultInterval="month" />)
    fireEvent.click(screen.getByRole('button', { name: /Set up auto-pay/ }))
    const phone = await screen.findByLabelText('Mobile number')
    await waitFor(() => expect(phone).toHaveFocus())
    fireEvent.click(screen.getByRole('button', { name: /Continue to Cashfree/ }))
    expect(screen.getByRole('alert')).toHaveTextContent('Enter your mobile number to continue.')
    fireEvent.change(phone, { target: { value: '98765 43210' } })
    fireEvent.click(screen.getByRole('button', { name: /Continue to Cashfree/ }))

    await screen.findByText('Finish approving auto-pay')
    expect(mocks.start).toHaveBeenLastCalledWith({ target: { kind: 'personal' }, interval: 'month', phone: '98765 43210' })
    expect(mocks.open).toHaveBeenCalledWith({ subscriptionSessionId: 'sub_session_1', mode: 'sandbox', target: '_blank' })

    fireEvent.click(screen.getByRole('button', { name: /Check status/ }))
    await screen.findByText('Creator Pro is active')
    expect(mocks.check).toHaveBeenCalledWith('c1')
    expect(mocks.refresh).toHaveBeenCalled()
  })

  it('polls the server while the member approves in the other tab', async () => {
    mocks.start.mockResolvedValue({ ok: true, checkoutId: 'c1', subscriptionSessionId: 's', mode: 'sandbox' })
    mocks.open.mockResolvedValue({ outcome: 'opened', target: '_blank' })
    mocks.check
      .mockResolvedValueOnce({ state: 'waiting', title: 'Finish approving auto-pay', message: 'Still waiting.' })
      .mockResolvedValueOnce({ state: 'pending_approval', title: 'Waiting for your bank to approve', message: 'Up to 2 working days.' })
    render(<PlanCheckout {...base} pollIntervalMs={20} />)
    fireEvent.click(screen.getByRole('button', { name: /Set up auto-pay/ }))
    expect(await screen.findByText('Waiting for your bank to approve')).toBeInTheDocument()
    expect(mocks.check).toHaveBeenCalledTimes(2)
    await new Promise((resolve) => setTimeout(resolve, 80))
    // Polling stops once the server has a final answer.
    expect(mocks.check).toHaveBeenCalledTimes(2)
  })

  it('offers to open Cashfree in this tab when the new tab was blocked', async () => {
    mocks.start.mockResolvedValue({ ok: true, checkoutId: 'c1', subscriptionSessionId: 's', mode: 'production' })
    mocks.open.mockResolvedValueOnce({ outcome: 'error', message: 'Popup blocked' }).mockResolvedValueOnce({ outcome: 'opened', target: '_self' })
    render(<PlanCheckout {...base} />)
    fireEvent.click(screen.getByRole('button', { name: /Set up auto-pay/ }))
    await screen.findByText(/The Cashfree window didn’t open \(Popup blocked\)/)
    fireEvent.click(screen.getByRole('button', { name: 'Open in this tab' }))
    await waitFor(() => expect(mocks.open).toHaveBeenLastCalledWith({ subscriptionSessionId: 's', mode: 'production', target: '_self' }))
  })

  it('says nothing about another tab when the blocked new tab fell back to this one', async () => {
    mocks.start.mockResolvedValue({ ok: true, checkoutId: 'c1', subscriptionSessionId: 's', mode: 'production' })
    mocks.open.mockResolvedValue({ outcome: 'opened', target: '_self' })
    render(<PlanCheckout {...base} />)
    fireEvent.click(screen.getByRole('button', { name: /Set up auto-pay/ }))
    await waitFor(() => expect(mocks.open).toHaveBeenCalledWith({ subscriptionSessionId: 's', mode: 'production', target: '_blank' }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByText('Finish approving auto-pay')).not.toBeInTheDocument()
    expect(mocks.check).not.toHaveBeenCalled()
  })

  it('shows server errors and a blocked-script message without leaving the chooser', async () => {
    mocks.start.mockResolvedValueOnce({ ok: false, error: 'You already have this plan on auto-renew. Nothing new was set up.' })
    render(<PlanCheckout {...base} />)
    fireEvent.click(screen.getByRole('button', { name: /Set up auto-pay/ }))
    await screen.findByText('You already have this plan on auto-renew. Nothing new was set up.')

    mocks.start.mockResolvedValueOnce({ ok: true, checkoutId: 'c1', subscriptionSessionId: 's', mode: 'sandbox' })
    mocks.open.mockResolvedValueOnce({ outcome: 'unavailable' })
    fireEvent.click(screen.getByRole('button', { name: /Set up auto-pay/ }))
    await screen.findByText(/The secure Cashfree window could not load/)
    expect(screen.getByRole('radio', { name: /Monthly/ })).toBeInTheDocument()
  })

  it('explains a blocked purchase instead of showing the button', () => {
    render(<PlanCheckout {...base} blockedMessage="Organization Pro can be bought once your organization is verified." />)
    expect(screen.getByText('Organization Pro can be bought once your organization is verified.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Set up auto-pay/ })).not.toBeInTheDocument()
  })

  it('says nothing but the refundable ₹1 check is charged before a plan that starts later', () => {
    render(<PlanCheckout {...base} onlyInterval="year" startsOn="1 Nov 2026" submitLabel="Switch to yearly · ₹999 per year" />)
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
    expect(screen.getByText(/Your yearly plan starts on 1 Nov 2026, when your current period ends, and renews automatically\. Nothing is charged before then except the refundable ₹1 check\./)).toBeInTheDocument()
    expect(screen.getByTestId('auto-pay-setup')).toHaveTextContent('Your first real payment of ₹999 is taken on 1 Nov 2026.')
    expect(screen.getByRole('button', { name: 'Switch to yearly · ₹999 per year' })).toBeInTheDocument()
  })
})

describe('the ₹1 check before Cashfree opens (owner 30 Nov)', () => {
  it('explains the ₹1 and the real first charge, and opens Cashfree only when the member continues', async () => {
    mocks.start.mockResolvedValue({ ok: true, checkoutId: 'c1', subscriptionSessionId: 's', mode: 'sandbox', firstCharge: { amountLabel: '₹999', on: '1 Feb 2027', limitLabel: '₹999', per: 'per year' } })
    mocks.open.mockResolvedValue({ outcome: 'opened', target: '_blank' })
    render(<PlanCheckout {...base} />)
    fireEvent.click(screen.getByRole('button', { name: /Set up auto-pay/ }))
    expect(await screen.findByTestId('authorization-notice')).toHaveTextContent(
      'Cashfree takes ₹1 now to check your auto-pay. It’s refunded in 3–5 working days.'
      + 'Your UPI app will show an auto-pay limit of up to ₹999 per year. That’s the most that can ever be taken, not a charge.'
      + 'Your first real payment of ₹999 is taken on 1 Feb 2027.',
    )
    expect(mocks.open).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Continue to Cashfree/ }))
    await waitFor(() => expect(mocks.open).toHaveBeenCalledWith({ subscriptionSessionId: 's', mode: 'sandbox', target: '_blank' }))
    // Still said while the member approves.
    expect(await screen.findByText('Your first real payment of ₹999 is taken on 1 Feb 2027.')).toBeInTheDocument()
  })

  it('opens Cashfree straight away when the first payment is taken on approval (no ₹1 check)', async () => {
    mocks.start.mockResolvedValue({ ok: true, checkoutId: 'c1', subscriptionSessionId: 's', mode: 'sandbox', firstCharge: null })
    mocks.open.mockResolvedValue({ outcome: 'opened', target: '_blank' })
    render(<PlanCheckout {...base} />)
    fireEvent.click(screen.getByRole('button', { name: /Set up auto-pay/ }))
    await waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('authorization-notice')).not.toBeInTheDocument()
  })
})

describe('a coupon code before checkout (owner 30 Nov)', () => {
  it('shows the server’s price line for the code and sends the code with the checkout', async () => {
    mocks.preview.mockResolvedValue({ ok: true, code: 'WELCOME3', label: '3 extra months free', line: '3 extra months free: free until 1 Mar 2027, then ₹99 per month.', firstCharge: { amountLabel: '₹99', on: '1 Mar 2027', limitLabel: '₹99', per: 'per month' } })
    mocks.start.mockResolvedValue({ ok: true, checkoutId: 'c1', subscriptionSessionId: 's', mode: 'sandbox', firstCharge: { amountLabel: '₹99', on: '1 Mar 2027', limitLabel: '₹99', per: 'per month' }, coupon: { code: 'WELCOME3', label: '3 extra months free' } })
    render(<PlanCheckout {...base} defaultInterval="month" allowCoupon />)
    fireEvent.click(screen.getByRole('button', { name: 'Have a coupon code?' }))
    fireEvent.change(screen.getByLabelText('Coupon code'), { target: { value: 'welcome3' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(await screen.findByText(/3 extra months free: free until 1 Mar 2027, then ₹99 per month\./)).toBeInTheDocument()
    // Owner (7 Dec): the box above the button follows the code: the ₹1 check, then the first payment after the free time.
    expect(screen.getByTestId('auto-pay-setup')).toHaveTextContent('Cashfree takes ₹1 now to check your auto-pay.')
    expect(screen.getByTestId('auto-pay-setup')).toHaveTextContent('Your first real payment of ₹99 is taken on 1 Mar 2027.')
    expect(mocks.preview).toHaveBeenCalledWith({ target: { kind: 'personal' }, interval: 'month', code: 'WELCOME3' })
    fireEvent.click(screen.getByRole('button', { name: 'Set up auto-pay · 3 extra months free' }))
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith({ target: { kind: 'personal' }, interval: 'month', couponCode: 'WELCOME3' }))
    // The ₹1 check and the first real payment come straight from the checkout.
    expect(await screen.findByTestId('authorization-notice')).toHaveTextContent('Your first real payment of ₹99 is taken on 1 Mar 2027.')
  })

  it('checks the code again for a new interval, and shows a refusal', async () => {
    mocks.preview
      .mockResolvedValueOnce({ ok: true, code: 'MONTHLY', label: '1 extra month free', line: '1 extra month free: free until 1 Jan 2027, then ₹99 per month.', firstCharge: null })
      .mockResolvedValueOnce({ ok: false, error: 'This code isn’t for yearly billing. Choose another payment interval.' })
    render(<PlanCheckout {...base} defaultInterval="month" allowCoupon />)
    fireEvent.click(screen.getByRole('button', { name: 'Have a coupon code?' }))
    fireEvent.change(screen.getByLabelText('Coupon code'), { target: { value: 'MONTHLY' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    await screen.findByText(/1 extra month free: free until/)
    fireEvent.click(screen.getByRole('radio', { name: /Yearly/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This code isn’t for yearly billing.')
    expect(mocks.preview).toHaveBeenLastCalledWith({ target: { kind: 'personal' }, interval: 'year', code: 'MONTHLY' })
    expect(screen.queryByText(/1 extra month free: free until/)).not.toBeInTheDocument()
  })

  it('offers no code field in plan changes such as Switch to yearly', () => {
    render(<PlanCheckout {...base} onlyInterval="year" startsOn="1 Nov 2026" />)
    expect(screen.queryByTestId('coupon-field')).not.toBeInTheDocument()
  })

  it('Part B: shows a percentage off with its discounted price and the ₹1 check before Cashfree opens', async () => {
    mocks.preview.mockResolvedValue({ ok: true, code: 'TWENTY', label: '20% off the first 3 monthly payments', line: '20% off: ₹79 for your first 3 monthly payments, then ₹99 a month.', firstCharge: { amountLabel: '₹79', on: null, discounted: true, discountPayments: 3, limitLabel: '₹99', per: 'per month' }, discount: true })
    mocks.start.mockResolvedValue({ ok: true, checkoutId: 'c1', subscriptionSessionId: 's', mode: 'sandbox', firstCharge: { amountLabel: '₹79', on: null, discounted: true, discountPayments: 3, limitLabel: '₹99', per: 'per month' }, coupon: { code: 'TWENTY', label: '20% off the first 3 monthly payments' } })
    render(<PlanCheckout {...base} defaultInterval="month" allowCoupon />)
    fireEvent.click(screen.getByRole('button', { name: 'Have a coupon code?' }))
    fireEvent.change(screen.getByLabelText('Coupon code'), { target: { value: 'twenty' } })
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }))
    expect(await screen.findByText(/20% off: ₹79 for your first 3 monthly payments, then ₹99 a month\./)).toBeInTheDocument()
    expect(screen.getByTestId('auto-pay-setup')).toHaveTextContent('Your UPI app will show up to ₹99 per month (the full price). We only take ₹79 for the first 3 payments and email you before each one.')
    expect(screen.queryByText(/before your free time ends/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Set up auto-pay · 20% off the first 3 monthly payments' }))
    await waitFor(() => expect(mocks.start).toHaveBeenCalledWith({ target: { kind: 'personal' }, interval: 'month', couponCode: 'TWENTY' }))
    expect(await screen.findByTestId('authorization-notice')).toHaveTextContent('Your first real payment of ₹79 is taken about a day after you approve auto-pay.')
    expect(mocks.open).not.toHaveBeenCalled()
  })
})

describe('UnfinishedCheckoutActions (owner 30 Nov)', () => {
  it('offers Check status, Reopen Cashfree window and Start again', () => {
    render(<UnfinishedCheckoutActions checkoutId="c1" />)
    expect(screen.getByRole('button', { name: /Check status/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Reopen Cashfree window/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Start again/ })).toBeInTheDocument()
  })

  it('reopens the saved Cashfree session', async () => {
    mocks.reopen.mockResolvedValue({ ok: true, checkoutId: 'c1', subscriptionSessionId: 'saved', mode: 'production', firstCharge: null })
    mocks.open.mockResolvedValue({ outcome: 'opened', target: '_blank' })
    render(<UnfinishedCheckoutActions checkoutId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: /Reopen Cashfree window/ }))
    await waitFor(() => expect(mocks.open).toHaveBeenCalledWith({ subscriptionSessionId: 'saved', mode: 'production', target: '_blank' }))
    expect(mocks.reopen).toHaveBeenCalledWith('c1')
  })

  it('asks before cancelling the unfinished setup, then refreshes the page to start a new checkout', async () => {
    mocks.restart.mockResolvedValue({ ok: true, state: 'restarted', title: 'The unfinished setup was cancelled', message: 'No money was taken for it.' })
    render(<UnfinishedCheckoutActions checkoutId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: /Start again/ }))
    expect(mocks.restart).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Yes, start again' }))
    await screen.findByText('The unfinished setup was cancelled. No money was taken for it.')
    expect(mocks.restart).toHaveBeenCalledWith('c1')
    expect(mocks.refresh).toHaveBeenCalled()
  })

  it('keeps the setup when the member changes their mind, and shows a refusal without refreshing', async () => {
    render(<UnfinishedCheckoutActions checkoutId="c1" />)
    fireEvent.click(screen.getByRole('button', { name: /Start again/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep this setup' }))
    expect(screen.queryByRole('button', { name: 'Yes, start again' })).not.toBeInTheDocument()

    mocks.restart.mockResolvedValue({ ok: false, error: 'Our payment partner didn’t confirm that the unfinished setup was cancelled, so nothing was changed.' })
    fireEvent.click(screen.getByRole('button', { name: /Start again/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, start again' }))
    await screen.findByText(/so nothing was changed/)
    expect(mocks.refresh).not.toHaveBeenCalled()
  })
})

describe('CancelAutoRenewButton', () => {
  it('confirms in the page, closes with Escape and returns focus', async () => {
    render(<CancelAutoRenewButton target={{ kind: 'personal' }} planLabel="Creator Pro" accessUntil="1 Nov 2026" />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel auto-renew' }))
    expect(screen.getByText('Turn off auto-renew?')).toBeInTheDocument()
    expect(screen.getByText(/Creator Pro stays active until 1 Nov 2026/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Keep auto-renew' })).toHaveFocus()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Keep auto-renew' }), { key: 'Escape' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel auto-renew' })).toHaveFocus())
    expect(mocks.cancel).not.toHaveBeenCalled()
  })

  it('shows the pending state and the result', async () => {
    let resolve: (value: unknown) => void = () => {}
    mocks.cancel.mockReturnValue(new Promise((done) => { resolve = done }))
    render(<CancelAutoRenewButton target={{ kind: 'personal' }} planLabel="Creator Pro" accessUntil="1 Nov 2026" />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel auto-renew' }))
    fireEvent.click(screen.getByRole('button', { name: 'Turn off auto-renew' }))
    expect(await screen.findByRole('button', { name: 'Turning off…' })).toBeDisabled()
    await act(async () => { resolve({ ok: true, message: 'Auto-renew is off. Creator Pro stays active until 1 Nov 2026, and nothing more will be charged.' }) })
    expect(screen.getByRole('status')).toHaveTextContent('Auto-renew is off.')
    // Round 14 (3.9): the action revalidates, which already re-renders the route.
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it('keeps the panel open with the error when cancelling fails', async () => {
    mocks.cancel.mockResolvedValue({ ok: false, error: 'Our payment partner didn’t confirm the cancellation, so auto-renew is still on. Please try again in a few minutes.' })
    render(<CancelAutoRenewButton target={{ kind: 'personal' }} planLabel="Creator Pro" accessUntil={null} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel auto-renew' }))
    expect(screen.getByText(/ends now because no paid period is left/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Turn off auto-renew' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('auto-renew is still on')
    expect(screen.getByRole('button', { name: 'Keep auto-renew' })).toBeInTheDocument()
  })
})

describe('What you’ll see when you set up auto-pay (owner 7 Dec)', () => {
  it('sits right above the Set up auto-pay button and follows the chosen interval', () => {
    render(<PlanCheckout {...base} defaultInterval="year" />)
    const box = screen.getByTestId('auto-pay-setup')
    expect(screen.getByText('What you’ll see when you set up auto-pay')).toBeInTheDocument()
    expect(box).toHaveTextContent('Your UPI app will show an auto-pay limit of up to ₹999 per year.')
    expect(box).toHaveTextContent('Your first payment of ₹999 is taken within 4 days of approving auto-pay.')
    expect(box).toHaveTextContent('Paying from a bank account? Your bank takes a few working days to approve the auto-pay.')
    expect(box).not.toHaveTextContent('₹1')
    // The box comes before the button in the page.
    const button = screen.getByRole('button', { name: /Set up auto-pay/ })
    expect(box.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: /Monthly/ }))
    expect(screen.getByTestId('auto-pay-setup')).toHaveTextContent('Your UPI app will show an auto-pay limit of up to ₹99 per month.')
  })

  it('a trial or a plan starting later: the ₹1 check comes first and the first payment is on that date', () => {
    render(<PlanCheckout {...base} defaultInterval="month" startsOn="8 Jan 2027" />)
    const items = within(screen.getByTestId('auto-pay-setup')).getAllByRole('listitem').map((item) => item.textContent)
    expect(items).toEqual([
      'Cashfree takes ₹1 now to check your auto-pay. It’s refunded in 3–5 working days.',
      'Your UPI app will show an auto-pay limit of up to ₹99 per month. That’s the most that can ever be taken, not a charge.',
      'Your first real payment of ₹99 is taken on 8 Jan 2027.',
      'Paying from a bank account? There’s no ₹1 check. Your bank takes a few working days to approve the auto-pay. We’ll email you once it’s approved, and your first payment is taken after that.',
    ])
  })
})
