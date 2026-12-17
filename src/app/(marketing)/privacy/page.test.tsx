import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import PrivacyPage from './page'

afterEach(() => cleanup())

describe('/privacy: apps, age and complaints (Dec 2026)', () => {
  it('describes only what the apps do: no notifications, camera, app lock, offline copy or crash-report lines (Dec 2026)', () => {
    render(<PrivacyPage />)

    const apps = screen.getByRole('heading', { name: 'Our iPhone and Android apps' }).closest('section')!
    for (const removed of [/notification token/, /take or pick a photo/, /biometric/, /keeps a copy of some information on your phone/, /Sentry/]) {
      expect(within(apps).queryByText(removed)).toBeNull()
    }
    expect(within(apps).getByText(/Signing in with Apple or Google/)).toBeVisible()
    expect(within(apps).getByText(/don’t use your phone’s location|don't use your phone's location/)).toHaveTextContent(
      'We note only the approximate city and country of each signed-in device, from its internet address.',
    )
    expect(within(apps).getByText(/do not read your contacts/)).toBeVisible()
  })

  it('says what is noted about each signed-in device, and where to see them', () => {
    render(<PrivacyPage />)
    const devices = screen.getByText(/we note how you signed in/)
    expect(devices).toHaveTextContent('the approximate city and country worked out from your internet address, and a scrambled (hashed) form of that address')
    expect(devices).toHaveTextContent('Settings → Password, email & sessions')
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
    // Owner (17 Dec): the "How we use your information" opening in plain words, not internal notes.
    expect(screen.getByText(/We use your account and profile information to run Sea N Shore/)).toHaveTextContent('Where you choose who can see something, we show it only to those people.')
    expect(screen.getByText('Private photos and files are served through expiring links, only to people allowed to see them.')).toBeVisible()
    expect(screen.getByText(/Only share what you're comfortable with your chosen audience seeing/)).toHaveTextContent('don\'t put passwords, document numbers or other sensitive details in public posts')
    expect(screen.queryByText(/should be respected|not intended to be exposed|first-party application flows/)).toBeNull()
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
