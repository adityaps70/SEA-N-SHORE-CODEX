import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import TermsPage from './page'

afterEach(() => cleanup())

describe('TermsPage', () => {
  it('explains user content ownership, platform licence and copyright complaints', () => {
    render(<TermsPage />)

    expect(screen.getByRole('heading', { name: /user content and intellectual property/i })).toBeVisible()
    expect(screen.getByText(/you retain ownership/i)).toBeVisible()
    expect(screen.getByText(/non-exclusive/i)).toBeVisible()
    expect(screen.getByRole('heading', { name: /copyright complaints and review/i })).toBeVisible()
    expect(screen.getByRole('link', { name: /copyright & ip policy/i })).toHaveAttribute('href', '/copyright')
  })

  it('names the operator and explains payments, auto-renewal and the marketplace role', () => {
    render(<TermsPage />)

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
  it('sets an 18+ minimum age', () => {
    render(<TermsPage />)

    expect(screen.getByRole('heading', { name: 'Who can use Sea N Shore' })).toBeVisible()
    expect(screen.getByText(/to create a Sea N Shore account or use the platform/)).toHaveTextContent('at least 18 years old')
    expect(screen.getByText(/belongs to someone under 18, we close it/)).toBeVisible()
  })

  it('states zero tolerance for objectionable content and abusive users, with examples', () => {
    render(<TermsPage />)

    expect(screen.getByRole('heading', { name: 'Zero tolerance for objectionable content and abusive users' })).toBeVisible()
    expect(screen.getByText(/threats, harassment, bullying/)).toBeVisible()
    expect(screen.getByText(/recruitment-fee scams, fake vacancies, fake or altered certificates/)).toBeVisible()
    expect(screen.getByText(/suspend or permanently close an account/)).toBeVisible()
  })

  it('explains reporting and blocking: acknowledged in 24 hours, resolved in 15 days, urgent reports acted on in 24 hours', () => {
    render(<TermsPage />)

    const reporting = screen.getByRole('heading', { name: 'Reporting, blocking and how fast we act' }).closest('section')!
    expect(within(reporting).getByText(/We acknowledge reports and complaints within 24 hours and resolve them within 15 days/)).toBeVisible()
    expect(within(reporting).getByText(/Reports of sexual content, impersonation, threats or scams are acted on within 24 hours/)).toBeVisible()
    expect(within(reporting).getByText(/Settings → Blocked & muted/)).toBeVisible()
  })

  it('covers the iPhone and Android apps, including deleting an account in the app', () => {
    render(<TermsPage />)

    const apps = screen.getByRole('heading', { name: 'Our iPhone and Android apps' }).closest('section')!
    expect(within(apps).getByText(/Standard Licensed Application End User License Agreement/)).toBeVisible()
    expect(within(apps).getByText(/Apple and Google are not parties to these terms/)).toBeVisible()
    expect(within(apps).getByText(/Settings → Delete account/)).toBeVisible()
  })
})

describe('TermsPage on phones', () => {
  it('has a "Jump to" chip row whose chips all land on a section, and 16px body text', () => {
    const { container } = render(<TermsPage />)
    const jump = screen.getByRole('navigation', { name: 'Jump to' })
    expect(jump).toHaveClass('md:hidden')
    const hrefs = within(jump).getAllByRole('link').map((link) => link.getAttribute('href'))
    expect(hrefs).toEqual(['#eligibility', '#responsible-use', '#community-standards', '#reporting', '#user-content', '#platform-ip', '#copyright-complaints', '#payments', '#mobile-apps', '#contact'])
    for (const href of hrefs) expect(container.querySelector(href as string)).not.toBeNull()
    expect(container.querySelector('article > div.space-y-7')).toHaveClass('text-sm', 'max-md:text-base')
  })
})
