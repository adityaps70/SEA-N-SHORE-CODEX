import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { Metadata } from 'next'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ settingsGet: vi.fn(), getSupportViewer: vi.fn(), getGrievanceOfficer: vi.fn() }))
vi.mock('@/features/site-settings/repository', () => ({ siteSettingsRepository: { get: mocks.settingsGet } }))
vi.mock('@/features/support/viewer', () => ({ getSupportViewer: mocks.getSupportViewer }))
vi.mock('@/features/site-settings/queries', () => ({ getGrievanceOfficer: mocks.getGrievanceOfficer }))
vi.mock('@/features/support/actions', () => ({ submitContactForm: vi.fn(async () => ({ status: 'idle' })) }))

import AppViewLayout, { metadata as layoutMetadata } from './layout'
import AppViewTermsPage, { metadata as termsMetadata } from './terms/page'
import AppViewPrivacyPage, { metadata as privacyMetadata } from './privacy/page'
import AppViewCopyrightPage, { metadata as copyrightMetadata } from './copyright/page'
import AppViewHelpPage, { metadata as helpMetadata } from './help/page'
import AppViewContactPage, { metadata as contactMetadata } from './contact/page'
import TermsPage from '@/app/(marketing)/terms/page'
import PrivacyPage from '@/app/(marketing)/privacy/page'
import CopyrightPage from '@/app/(marketing)/copyright/page'
import ContactPage from '@/app/(marketing)/contact/page'
import { SALES_PATH_PREFIXES } from '@/features/app-view/paths'

const noSearchParams = { searchParams: Promise.resolve({}) }

/** The five app-view pages, rendered the way Next renders them: inside the app-view layout. */
const APP_VIEW_PAGES: Array<[string, () => Promise<ReactElement> | ReactElement]> = [
  ['/app-view/terms', () => AppViewTermsPage()],
  ['/app-view/privacy', () => AppViewPrivacyPage()],
  ['/app-view/copyright', () => AppViewCopyrightPage()],
  ['/app-view/help', () => AppViewHelpPage()],
  ['/app-view/contact', () => AppViewContactPage(noSearchParams)],
]

async function renderAppView(page: () => Promise<ReactElement> | ReactElement) {
  return render(<AppViewLayout>{await page()}</AppViewLayout>)
}

function mainText(container: HTMLElement) {
  const main = container.querySelectorAll('main')
  expect(main).toHaveLength(1)
  return main[0]!.textContent ?? ''
}

function hrefs(container: HTMLElement) {
  return [...container.querySelectorAll('a[href]')].map((link) => link.getAttribute('href') ?? '')
}

function isSalesLink(href: string) {
  let path: string
  try {
    const url = new URL(href, 'https://seanshore.in')
    if (url.origin !== 'https://seanshore.in') return false
    path = url.pathname.toLowerCase()
  } catch {
    return false
  }
  return SALES_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)) || /pricing|checkout|upgrade|billing/.test(path)
}

beforeEach(() => {
  mocks.settingsGet.mockRejectedValue(new Error('no database in tests'))
  mocks.getSupportViewer.mockResolvedValue(null)
  mocks.getGrievanceOfficer.mockResolvedValue({ name: '', email: '', responseTime: '' })
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('app view: the legal wording is the same as on the website', () => {
  it.each([
    ['Terms', () => TermsPage(), () => AppViewTermsPage()],
    ['Privacy', () => PrivacyPage(), () => AppViewPrivacyPage()],
    ['Copyright', () => CopyrightPage(), () => AppViewCopyrightPage()],
    ['Contact', () => ContactPage(noSearchParams), () => AppViewContactPage(noSearchParams)],
  ] as Array<[string, () => Promise<ReactElement> | ReactElement, () => Promise<ReactElement> | ReactElement]>)(
    '%s: the app view shows exactly the text of the website page',
    async (_name, website, appView) => {
      const site = render(await website())
      const siteText = mainText(site.container)
      cleanup()
      const app = await renderAppView(appView)
      const appText = mainText(app.container)
      expect(siteText.length).toBeGreaterThan(500)
      expect(appText).toBe(siteText)
    },
  )

  it('keeps sentences that mention prices and payments in the Terms', async () => {
    await renderAppView(() => AppViewTermsPage())
    expect(screen.getByRole('heading', { name: 'Payments, plans and paid content' })).toBeVisible()
    expect(screen.getByText(/Prices are in Indian rupees \(INR\)/)).toBeVisible()
    expect(screen.getByTestId('terms-free-trials')).toHaveTextContent(/refundable ₹1 check/)
  })
})

describe('app view: nothing to buy, one tap away', () => {
  it.each(APP_VIEW_PAGES)('%s has no link to pricing, checkout, plans or billing', async (_path, page) => {
    const { container } = await renderAppView(page)
    const links = hrefs(container)
    expect(links.length).toBeGreaterThan(0)
    expect(links.filter(isSalesLink)).toEqual([])
    expect(container.querySelectorAll('form[action*="checkout"], form[action*="pricing"]')).toHaveLength(0)
  })

  it.each(APP_VIEW_PAGES)('%s has no site header, footer or skip link', async (_path, page) => {
    const { container } = await renderAppView(page)
    expect(container.querySelector('header, footer')).toBeNull()
    expect(screen.queryByRole('banner')).toBeNull()
    expect(screen.queryByRole('contentinfo')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Skip to content' })).toBeNull()
    expect(screen.queryByRole('link', { name: /sign in|join now|sign up/i })).toBeNull()
  })

  it('shows "Pricing" in the Terms and on Contact as plain text, with the same words', async () => {
    for (const page of [() => AppViewTermsPage(), () => AppViewContactPage(noSearchParams)]) {
      await renderAppView(page)
      const related = screen.getByRole('navigation', { name: 'Related policies' })
      expect(within(related).getByText('Pricing').closest('a')).toBeNull()
      expect(within(related).queryByRole('link', { name: 'Pricing' })).toBeNull()
      cleanup()
    }
  })

  it('on the website, the same "Pricing" is still a link (the normal pages are unchanged)', async () => {
    render(await TermsPage())
    const related = screen.getByRole('navigation', { name: 'Related policies' })
    expect(within(related).getByRole('link', { name: 'Pricing' })).toHaveAttribute('href', '/pricing')
  })

  it('the app-view layout draws no site chrome', () => {
    const source = readFileSync(join(process.cwd(), 'src/app/(app-view)/app-view/layout.tsx'), 'utf8')
    expect(source).not.toMatch(/PublicHeader|SiteFooter|MemberChrome|MarketingChrome|AppFooter|RailFooter/)
  })
})

describe('app view: links between the app-view pages stay in the app view', () => {
  it('Terms links Copyright, Privacy and Contact in the app view; other policies are plain text', async () => {
    await renderAppView(() => AppViewTermsPage())
    expect(screen.getByRole('link', { name: /copyright & ip policy/i })).toHaveAttribute('href', '/app-view/copyright')
    expect(screen.getAllByRole('link', { name: 'Contact us' })[0]).toHaveAttribute('href', '/app-view/contact')
    const related = screen.getByRole('navigation', { name: 'Related policies' })
    expect(within(related).getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/app-view/privacy')
    expect(within(related).queryByRole('link', { name: 'Refunds & cancellation' })).toBeNull()
    expect(within(related).getByText('Refunds & cancellation')).toBeVisible()
  })

  it('Privacy links Terms and Contact, Copyright links Terms, Contact links Help and Privacy', async () => {
    await renderAppView(() => AppViewPrivacyPage())
    let related = screen.getByRole('navigation', { name: 'Related policies' })
    expect(within(related).getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/app-view/terms')
    expect(within(related).getByRole('link', { name: 'Contact us' })).toHaveAttribute('href', '/app-view/contact')
    cleanup()

    await renderAppView(() => AppViewCopyrightPage())
    expect(screen.getByRole('link', { name: 'Read Terms' })).toHaveAttribute('href', '/app-view/terms')
    cleanup()

    await renderAppView(() => AppViewContactPage(noSearchParams))
    expect(screen.getByRole('link', { name: 'Help' })).toHaveAttribute('href', '/app-view/help')
    expect(screen.getAllByRole('link', { name: 'Privacy Policy' })[0]).toHaveAttribute('href', '/app-view/privacy#your-rights')
    related = screen.getByRole('navigation', { name: 'Related policies' })
    expect(within(related).getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/app-view/terms')
  })
})

describe('app view: Help shows free features only', () => {
  it('leaves out the paid-plan, price, buying and organisation-admin questions and topics', async () => {
    const { container } = await renderAppView(() => AppViewHelpPage())
    const faq = screen.getByRole('region', { name: 'Frequently asked questions' })
    for (const question of [
      'What do the paid plans cost?',
      'How does the free trial work?',
      'Do plans renew automatically? How do I cancel?',
      'How do I pay for a course or an event ticket?',
      'Can I sell my own course or run a paid event?',
      'How do I post a job as a company?',
      'What does Organization Pro add?',
    ]) {
      expect(within(faq).queryByText(question)).toBeNull()
    }
    expect(within(faq).queryByRole('heading', { name: 'Payments & plans' })).toBeNull()
    expect(container.textContent).not.toMatch(/₹/)
    expect(screen.queryByText('Plans and prices')).toBeNull()
    expect(screen.queryByRole('link', { name: /See pricing/ })).toBeNull()

    // The FAQPage data lists only what is shown.
    const data = JSON.parse(container.querySelector('script[type="application/ld+json"]')?.textContent ?? '{}')
    expect(data.mainEntity).toHaveLength(container.querySelectorAll('details').length)
  })

  it('keeps the free questions, topics and support contacts, with Contact in the app view', async () => {
    await renderAppView(() => AppViewHelpPage())
    const faq = screen.getByRole('region', { name: 'Frequently asked questions' })
    for (const question of ['Is Sea N Shore free?', 'What is the Maritime Passport?', 'How do I apply for a job?', 'Who can message me, and how do messages work?', 'How do I delete my account, and what happens?', 'I forgot my password. How do I reset it?']) {
      expect(within(faq).getByText(question)).toBeInTheDocument()
    }
    expect(screen.queryByRole('link', { name: /Open data controls/ })).toBeNull()
    expect(screen.getByText(/Open data controls/)).toBeVisible()
    const support = screen.getByRole('heading', { name: 'Contact support' }).parentElement!
    expect(within(support).getByRole('link', { name: 'Contact us' })).toHaveAttribute('href', '/app-view/contact')
    expect(within(support).getByRole('link', { name: 'Contact support' })).toHaveAttribute('href', '/app-view/contact#contact-form')
    expect(within(faq).getByRole('link', { name: 'Contact support about a lost device' })).toHaveAttribute('href', '/app-view/contact?topic=account#contact-form')
    expect(screen.getByRole('link', { name: 'info@beaufortmarine.in' })).toHaveAttribute('href', 'mailto:info@beaufortmarine.in')
  })
})

describe('app view: kept out of search', () => {
  it.each([
    ['layout', layoutMetadata],
    ['terms', termsMetadata],
    ['privacy', privacyMetadata],
    ['copyright', copyrightMetadata],
    ['help', helpMetadata],
    ['contact', contactMetadata],
  ] as Array<[string, Metadata]>)('%s is noindex, nofollow and names no canonical', (_name, metadata) => {
    expect(metadata.robots).toEqual({ index: false, follow: false })
    expect(metadata.alternates?.canonical).toBeUndefined()
  })
})

describe('app view: the only links are to the other app-view pages (owner, 15 Dec)', () => {
  /** Another app-view page, a place on the same page, or an email address or phone number to contact us. */
  function allowed(href: string) {
    return href.startsWith('#') || /^(mailto|tel):/.test(href) || /^\/app-view\/(terms|privacy|copyright|help|contact)([?#].*)?$/.test(href)
  }

  it.each(APP_VIEW_PAGES)('%s links nowhere else (the website and other sites are plain text)', async (_path, page) => {
    const { container } = await renderAppView(page)
    expect(hrefs(container).filter((href) => !allowed(href))).toEqual([])
  })
})
