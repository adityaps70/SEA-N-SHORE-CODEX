import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Auto-pay free trials (PR 4): the page reads the plan_trials_2027 site setting on every request.
const settings = vi.hoisted(() => ({ get: vi.fn() }))
vi.mock('@/features/site-settings/repository', () => ({ siteSettingsRepository: { get: settings.get } }))

import TermsPage from './page'

afterEach(() => cleanup())
beforeEach(() => {
  settings.get.mockReset()
  settings.get.mockRejectedValue(new Error('no database in tests'))
})

describe('TermsPage', () => {
  it('explains user content ownership, platform licence and copyright complaints', async () => {
    render(await TermsPage())

    expect(screen.getByRole('heading', { name: /user content and intellectual property/i })).toBeVisible()
    expect(screen.getByText(/you retain ownership/i)).toBeVisible()
    expect(screen.getByText(/non-exclusive/i)).toBeVisible()
    expect(screen.getByRole('heading', { name: /copyright complaints and review/i })).toBeVisible()
    expect(screen.getByRole('link', { name: /copyright & ip policy/i })).toHaveAttribute('href', '/copyright')
  })

  it('names the operator and explains payments, auto-renewal and the marketplace role', async () => {
    render(await TermsPage())

    expect(screen.getAllByText(/Beaufort Marine Services LLP/).length).toBeGreaterThan(0)
    expect(screen.getByText(/0502, Hermes Hiranandani Fortune City, Bhokarpada, Panvel, Raigad, Maharashtra 410206, India/)).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Payments, plans and paid content' })).toBeVisible()
    expect(screen.getByText(/processed by our payment gateway, Cashfree Payments/)).toBeVisible()
    expect(screen.getByText(/Prices are in Indian rupees \(INR\) and include applicable taxes where this is stated/)).toBeVisible()
    expect(screen.getByText(/renew automatically at the end of each monthly or yearly period/)).toBeVisible()
    expect(screen.getByText(/pay them their share, minus a platform fee/)).toBeVisible()
    expect(screen.getAllByRole('link', { name: /Refund & cancellation/ })[0]).toHaveAttribute('href', '/refunds')
    expect(screen.getAllByRole('link', { name: /Shipping & delivery/ })[0]).toHaveAttribute('href', '/shipping')
    expect(screen.getAllByRole('link', { name: /Contact us/i })[0]).toHaveAttribute('href', '/contact')
  })
})

describe('TermsPage safety terms (App Store 1.2 / Google Play UGC, Dec 2026)', () => {
  it('sets an 18+ minimum age', async () => {
    render(await TermsPage())

    expect(screen.getByRole('heading', { name: 'Who can use Sea N Shore' })).toBeVisible()
    expect(screen.getByText(/to create a Sea N Shore account or use the platform/)).toHaveTextContent('at least 18 years old')
    expect(screen.getByText(/belongs to someone under 18, we close it/)).toBeVisible()
  })

  it('states zero tolerance for objectionable content and abusive users, with examples', async () => {
    render(await TermsPage())

    expect(screen.getByRole('heading', { name: 'Zero tolerance for objectionable content and abusive users' })).toBeVisible()
    expect(screen.getByText(/threats, harassment, bullying/)).toBeVisible()
    expect(screen.getByText(/recruitment-fee scams, fake vacancies, fake or altered certificates/)).toBeVisible()
    expect(screen.getByText(/suspend or permanently close an account/)).toBeVisible()
  })

  it('explains reporting and blocking: acknowledged in 24 hours, resolved in 15 days, urgent reports acted on in 24 hours', async () => {
    render(await TermsPage())

    const reporting = screen.getByRole('heading', { name: 'Reporting, blocking and how fast we act' }).closest('section')!
    expect(within(reporting).getByText(/We acknowledge reports and complaints within 24 hours and resolve them within 15 days/)).toBeVisible()
    expect(within(reporting).getByText(/Reports of sexual content, impersonation, threats or scams are acted on within 24 hours/)).toBeVisible()
    expect(within(reporting).getByText(/Settings → Blocked & muted/)).toBeVisible()
  })

  it('covers the iPhone and Android apps, including deleting an account in the app', async () => {
    render(await TermsPage())

    const apps = screen.getByRole('heading', { name: 'Our iPhone and Android apps' }).closest('section')!
    expect(within(apps).getByText(/Standard Licensed Application End User License Agreement/)).toBeVisible()
    expect(within(apps).getByText(/Apple and Google are not parties to these terms/)).toBeVisible()
    expect(within(apps).getByText(/Settings → Delete account/)).toBeVisible()
  })
})

describe('TermsPage on phones', () => {
  it('has a "Jump to" chip row whose chips all land on a section, and 16px body text', async () => {
    const { container } = render(await TermsPage())
    const jump = screen.getByRole('navigation', { name: 'Jump to' })
    expect(jump).toHaveClass('md:hidden')
    const hrefs = within(jump).getAllByRole('link').map((link) => link.getAttribute('href'))
    expect(hrefs).toEqual(['#eligibility', '#responsible-use', '#community-standards', '#reporting', '#user-content', '#platform-ip', '#copyright-complaints', '#payments', '#mobile-apps', '#contact'])
    for (const href of hrefs) expect(container.querySelector(href as string)).not.toBeNull()
    expect(container.querySelector('article > div.space-y-7')).toHaveClass('text-sm', 'max-md:text-base')
  })
})

describe('TermsPage free trials (auto-pay trials from 1 Jan 2027)', () => {
  const SETTINGS = { earlyAccessProfileIds: [], earlyAccessCompanyIds: [], testTrialDays: null, refundWindow48h: false, trialsOutsideIndia: false, merchantChargedTrials: false }
  const ITEM = "Free trials. Each member and each organization can have one free trial of Creator Pro or Organization Pro, once. From 1 January 2027 a free trial lasts one month and starts only after you set up an auto-pay mandate at checkout, with UPI AutoPay, a card or a bank account. Setting it up may include a refundable ₹1 check. Before you approve, we show the date the trial ends and the price you will pay after it. If you do not cancel, the first payment is taken automatically on that date. We email you 7 days and 3 days before. The plan then renews as described above. To cancel, turn off auto-renew in Settings → Membership & billing (or the organization's Plan & billing) at least 2 days before the trial end date. You are not charged, and Pro stays on until that date. Cancelling the mandate in your UPI app or with your bank also stops the payment if done at least 2 days before. Trials started before 1 January 2027 keep the terms they were started on. If auto-pay is not approved, no trial starts and you can try again."
  const INDIA = ' Free trials are open to members who live in India or hold Indian nationality, and to organizations based in India.'

  it('adds the free-trial item straight after the auto-renew item, with the India sentence while trials outside India are off', async () => {
    settings.get.mockResolvedValue(SETTINGS)
    render(await TermsPage())

    const item = screen.getByTestId('terms-free-trials')
    expect(item.textContent).toBe(ITEM + INDIA)
    // Owner (13 Dec): the second reminder moved from 1 day to 3 days before the first payment.
    expect(item.textContent).toContain(' We email you 7 days and 3 days before. ')
    expect(item.textContent).not.toContain('1 day before')
    expect(within(item).getByText('Free trials.').tagName).toBe('STRONG')
    expect(item.previousElementSibling?.textContent).toMatch(/^\s*Creator Pro and Organization Pro renew automatically/)
    expect(settings.get).toHaveBeenCalledWith('plan_trials_2027')
  })

  it('leaves the India sentence out once trials outside India are switched on', async () => {
    settings.get.mockResolvedValue({ ...SETTINGS, trialsOutsideIndia: true })
    render(await TermsPage())

    expect(screen.getByTestId('terms-free-trials').textContent).toBe(ITEM)
  })

  it('uses the defaults (switch off) when the setting cannot be read, and renders on every request', async () => {
    render(await TermsPage())

    expect(screen.getByTestId('terms-free-trials').textContent).toBe(ITEM + INDIA)
    expect(screen.getByText('Last updated: 13 December 2026')).toBeVisible()
    const { dynamic } = await import('./page')
    expect(dynamic).toBe('force-dynamic')
  })
})
