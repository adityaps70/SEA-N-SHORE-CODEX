import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import PrivacyPage from './page'

afterEach(() => cleanup())

describe('/privacy: apps, age and complaints (Dec 2026)', () => {
  it('explains what the apps use: notifications, camera and photos, biometrics, offline copies and crash reports', () => {
    render(<PrivacyPage />)

    const apps = screen.getByRole('heading', { name: 'Our iPhone and Android apps' }).closest('section')!
    expect(within(apps).getByText(/notification token for your device/)).toBeVisible()
    expect(within(apps).getByText(/only when you choose to take or pick a photo or document/)).toBeVisible()
    expect(within(apps).getByText(/We never receive biometric data/)).toBeVisible()
    expect(within(apps).getByText(/removed when you sign out or delete the app/)).toBeVisible()
    expect(within(apps).getByText(/Crash reports do not include your messages or posts/)).toBeVisible()
    expect(within(apps).getByText(/do not read your contacts or your location/)).toBeVisible()
  })

  it('says who sees reported content, including private messages', () => {
    render(<PrivacyPage />)
    expect(screen.getByText(/When you report something, including a private message, our moderation team sees the reported content and your reason/)).toBeVisible()
    expect(screen.getByText(/Only Sea N Shore administrators see reported private messages/)).toBeVisible()
  })

  it('is only for people aged 18 and over', () => {
    render(<PrivacyPage />)
    expect(screen.getByRole('heading', { name: 'Only for people aged 18 and over' })).toBeVisible()
  })

  it('makes the same complaint promise as everywhere else, and explains what deletion keeps', () => {
    render(<PrivacyPage />)

    expect(screen.getByText(/with the subject "Grievance"/)).toHaveTextContent('We acknowledge reports and complaints within 24 hours and resolve them within 15 days. Reports of sexual content, impersonation, threats or scams are acted on within 24 hours.')
    expect(screen.getByText(/We keep only the records the law requires us to keep/)).toBeVisible()
  })
})

describe('/privacy', () => {
  it('names the operator, keeps the existing content and explains payments and data requests', () => {
    render(<PrivacyPage />)
    expect(screen.getByText('Beaufort Marine Services LLP')).toBeVisible()
    expect(screen.getByText(/0502, Hermes Hiranandani Fortune City, Bhokarpada, Panvel, Raigad, Maharashtra 410206, India/)).toBeVisible()
    expect(screen.getByText(/uses account and professional-profile information/)).toBeVisible()
    expect(screen.getByText(/processed by our payment gateway, Cashfree Payments/)).toBeVisible()
    expect(screen.getByText(/our sign-up form uses Cloudflare Turnstile/)).toBeVisible()
    // SEO round 1 (9): anonymous visit counting.
    expect(screen.getByText(/count anonymous page visits on our own servers/)).toHaveTextContent('no cookies and no outside analytics service, and we do not store IP addresses')
    expect(screen.getByRole('link', { name: 'Cloudflare Turnstile Privacy Addendum' })).toHaveAttribute('href', 'https://www.cloudflare.com/turnstile-privacy-policy/')
    expect(screen.getByRole('heading', { name: 'Your data requests and grievances' }).closest('section')).toHaveAttribute('aria-labelledby', 'your-rights')
    expect(screen.getByRole('link', { name: 'info@beaufortmarine.in' })).toHaveAttribute('href', 'mailto:info@beaufortmarine.in')
    expect(screen.getByRole('link', { name: /Your data & privacy/ })).toHaveAttribute('href', '/settings#your-data')
    expect(screen.getByRole('link', { name: 'Contact us' })).toHaveAttribute('href', '/contact')
  })
})

describe('/privacy on phones', () => {
  it('has a "Jump to" chip row for its sections', () => {
    const { container } = render(<PrivacyPage />)
    const jump = screen.getByRole('navigation', { name: 'Jump to' })
    expect(jump).toHaveClass('md:hidden')
    const hrefs = within(jump).getAllByRole('link').map((link) => link.getAttribute('href'))
    expect(hrefs).toEqual(['#how-we-use', '#mobile-apps', '#payments', '#age', '#your-rights'])
    for (const href of hrefs) expect(container.querySelector(href as string)).not.toBeNull()
  })
})
