import fs from 'node:fs'
import path from 'node:path'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getVerifiedUser: vi.fn(),
  loadPublicPlanPrices: vi.fn(),
  googleEnabled: false,
  cookies: new Map<string, string>(),
  noVideos: false,
  redirect: vi.fn((href: string) => {
    throw new Error(`NEXT_REDIRECT ${href}`)
  }),
}))

vi.mock('@/features/auth/queries', () => ({ getVerifiedUser: mocks.getVerifiedUser }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (mocks.cookies.has(name) ? { name, value: mocks.cookies.get(name) } : undefined) }),
}))
vi.mock('next/navigation', async (importOriginal) => ({ ...(await importOriginal<typeof import('next/navigation')>()), redirect: mocks.redirect }))
vi.mock('@/features/billing/public-prices', () => ({ loadPublicPlanPrices: mocks.loadPublicPlanPrices }))
vi.mock('@/lib/env', () => ({
  getCognitoEnvironment: () => ({ AWS_COGNITO_GOOGLE_ENABLED: mocks.googleEnabled }),
}))
// next/font/local is compiled by Next.js; under vitest each call returns its variable class name.
vi.mock('next/font/local', () => ({
  default: (options: { variable: string }) => ({ className: 'font', variable: `font-var${options.variable}`, style: {} }),
}))
vi.mock('@/features/newsletter/components/newsletter-footer-signup', () => ({
  NewsletterFooterSignup: () => <form aria-label="Newsletter sign-up" />,
}))

vi.mock('@/features/help/how-to-videos', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/help/how-to-videos')>()
  return { ...actual, get HELP_VIDEO_SLOTS() { return mocks.noVideos ? actual.HELP_VIDEO_SLOTS.map((slot) => ({ ...slot, videoKey: '' })) : actual.HELP_VIDEO_SLOTS } }
})

import { configuredHelpVideos } from '@/features/help/how-to-videos'
import Home, { metadata } from './page'

const SEEDED_PRICES = [
  { planCode: 'creator_pro', interval: 'month', amountMinor: 9_900, currency: 'INR', active: true },
  { planCode: 'creator_pro', interval: 'year', amountMinor: 99_900, currency: 'INR', active: true },
  { planCode: 'organization_pro', interval: 'month', amountMinor: 199_900, currency: 'INR', active: true },
  { planCode: 'organization_pro', interval: 'half_year', amountMinor: 1_000_000, currency: 'INR', active: true },
  { planCode: 'organization_pro', interval: 'year', amountMinor: 1_499_900, currency: 'INR', active: true },
]

async function renderHome() {
  return render(await Home())
}

// Auto-pay free trials (PR 4): the trial badge follows the date (1 Jan 2027 00:00 IST); these tests describe the
// offer before it unless they set another time.
const BEFORE_SWITCH = new Date('2026-12-13T06:30:00.000Z')
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(BEFORE_SWITCH)
  mocks.cookies.clear()
  mocks.getVerifiedUser.mockResolvedValue(null)
  mocks.loadPublicPlanPrices.mockResolvedValue({ prices: SEEDED_PRICES, available: true })
  mocks.googleEnabled = false
  mocks.noVideos = false
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.useRealTimers()
})

const SECTION_IDS = ['jobs', 'passport', 'learn', 'events', 'feed', 'organizations', 'pricing'] as const

describe('public landing page', () => {
  it('uses its self-hosted fonts and links nothing from Google Fonts', async () => {
    const { container } = await renderHome()

    const root = container.querySelector('.lp')
    expect(root).toHaveClass('font-var--font-landing-display', 'font-var--font-landing-body')
    expect(document.querySelector('link[href*="fonts.googleapis.com"], link[href*="fonts.gstatic.com"]')).toBeNull()
    expect(container.querySelector('link[href*="fonts.googleapis.com"], link[href*="fonts.gstatic.com"]')).toBeNull()
  })

  it('leads with the approved headline and the section headings in order', async () => {
    await renderHome()

    const h1 = screen.getByRole('heading', { level: 1 })
    expect(h1).toHaveAccessibleName('Welcome to the global community for seafarers, shore staff, recruiters, trainers and ship managers')

    const h2s = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)
    expect(h2s).toEqual([
      'One free account. Everything your maritime career needs.',
      'Know your fit before you apply.',
      'A profile recruiters read in 10 seconds.',
      'Courses with certificates you can show.',
      'Webinars, workshops and port meetups.',
      'Where the industry talks shop.',
      'Whether you’re on the bridge or behind the desk.',
      'Create your organization’s page. Hire, post and teach from it.',
      'Backed by people who already run ships and crews.',
      'Free to join. Pay only when you publish or hire.',
      'Frequently asked questions',
      'Your next contract, course or crew starts here.',
      // SEO round 1: footer column titles are h2 (the footer is its own landmark), not h4.
      'Product',
      'Company',
      'Help & legal',
      'Follow',
    ])

    // SEO round 1: no heading skips a level (h1 → h2 → h3), the order search and accessibility audits check.
    const levels = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((heading) => Number(heading.tagName[1]))
    expect(levels[0]).toBe(1)
    levels.forEach((level, index) => {
      if (index > 0) expect(level).toBeLessThanOrEqual(levels[index - 1]! + 1)
    })
    expect(document.querySelectorAll('h1')).toHaveLength(1)
  })

  it('offers sign-in like LinkedIn, pointing at the real auth routes', async () => {
    mocks.googleEnabled = true
    await renderHome()

    const signIn = screen.getByRole('group', { name: 'Sign in to Sea N Shore' })
    expect(within(signIn).getByRole('link', { name: /Continue with Google/ })).toHaveAttribute('href', '/auth/google/start?intent=sign-in')
    expect(within(signIn).queryByRole('link', { name: /Continue with mobile number/ })).not.toBeInTheDocument()
    expect(within(signIn).getByRole('link', { name: /Sign in with email/ })).toHaveAttribute('href', '/auth/sign-in')
    expect(within(signIn).getByRole('link', { name: /Join now — it’s free/ })).toHaveAttribute('href', '/auth/sign-up')
    expect(within(signIn).getByRole('link', { name: 'User Agreement' })).toHaveAttribute('href', '/terms')
    expect(within(signIn).getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/privacy')
    expect(within(signIn).getByRole('link', { name: 'Refund Policy' })).toHaveAttribute('href', '/refunds')

    const header = screen.getByRole('banner')
    expect(within(header).getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/auth/sign-in')
    expect(within(header).getByRole('link', { name: 'Join now' })).toHaveAttribute('href', '/auth/sign-up')
  })

  it('hides "Continue with Google" when Google sign-in is switched off', async () => {
    mocks.googleEnabled = false
    await renderHome()

    expect(screen.queryByRole('link', { name: /Continue with Google/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Continue with mobile number/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/Google account/)).not.toBeInTheDocument()
  })

  it('shows signed-in visitors a way back into the app instead of sign-in buttons', async () => {
    mocks.getVerifiedUser.mockResolvedValue({ id: 'user-1' })
    await renderHome()

    expect(screen.queryByRole('link', { name: /Sign in with email/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Join now' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: 'Go to Home' })[0]).toHaveAttribute('href', '/home')
  })

  it('opens the feed for a signed-in member launching the Home Screen app, and only then (Round I, I3)', async () => {
    mocks.cookies.set('sns_display_mode', 'standalone')
    mocks.getVerifiedUser.mockResolvedValue({ id: 'user-1' })
    await expect(renderHome()).rejects.toThrow('NEXT_REDIRECT /home')
    expect(mocks.redirect).toHaveBeenCalledWith('/home')

    // Signed out in the app: the landing page, with its sign-in buttons.
    mocks.redirect.mockClear()
    mocks.getVerifiedUser.mockResolvedValue(null)
    await renderHome()
    expect(mocks.redirect).not.toHaveBeenCalled()
    expect(screen.getAllByRole('link', { name: 'Join now' }).length).toBeGreaterThan(0)
  })

  it('leaves the header and footer to the member app chrome for signed-in visitors (Round H, H6)', async () => {
    mocks.getVerifiedUser.mockResolvedValue({ id: 'user-1' })
    const { container } = await renderHome()

    // No cut-down Home / My Profile landing header and no second footer: the marketing layout
    // draws the app header, phone bars and the site footer around the page (marketing-layout.test.tsx).
    expect(screen.queryByRole('banner')).not.toBeInTheDocument()
    expect(screen.queryByRole('contentinfo')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'My Profile' })).not.toBeInTheDocument()
    // The top progress bar would sit over the fixed app header.
    expect(container.querySelector('.progress')).toBeNull()
    // The landing content itself is unchanged.
    expect(container.querySelector('main#main-content')).not.toBeNull()
    for (const id of SECTION_IDS) expect(container.querySelector(`section#${id}`), `section #${id}`).not.toBeNull()
  })

  it('keeps the reading progress bar for visitors (Round H, H6)', async () => {
    mocks.getVerifiedUser.mockResolvedValue(null)
    const { container } = await renderHome()
    expect(container.querySelector('.progress')).not.toBeNull()
  })

  it('still renders for an anonymous visitor when auth resolution fails', async () => {
    mocks.getVerifiedUser.mockRejectedValue(new Error('cognito down'))
    await renderHome()
    expect(screen.getByRole('link', { name: /Sign in with email/ })).toBeInTheDocument()
  })

  it('has every anchored section and header navigation that points to it', async () => {
    const { container } = await renderHome()

    for (const id of SECTION_IDS) {
      expect(container.querySelector(`section#${id}`), `section #${id}`).not.toBeNull()
    }
    for (const name of ['Main', 'Sections']) {
      const nav = screen.getByRole('navigation', { name })
      const hrefs = within(nav).getAllByRole('link').map((link) => link.getAttribute('href'))
      expect(hrefs).toEqual(SECTION_IDS.map((id) => `#${id}`))
    }
    expect(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'For companies' })).toHaveAttribute('href', '#organizations')
  })

  it('links feature calls to action to real pages', async () => {
    await renderHome()

    expect(screen.getByRole('link', { name: /Browse jobs/ })).toHaveAttribute('href', '/jobs')
    expect(screen.getByRole('link', { name: /Explore courses/ })).toHaveAttribute('href', '/learn')
    expect(screen.getByRole('link', { name: /See upcoming events/ })).toHaveAttribute('href', '/events')
    expect(screen.getByRole('link', { name: /Create your free Passport/ })).toHaveAttribute('href', '/auth/sign-up')
    expect(screen.getByRole('link', { name: 'Create your organization page' })).toHaveAttribute('href', '/organizations?register=1#update-application')
    expect(screen.getByRole('link', { name: 'See Organization Pro' })).toHaveAttribute('href', '/pricing')
    expect(screen.getByRole('link', { name: 'Join Sea N Shore free' })).toHaveAttribute('href', '/auth/sign-up')
  })

  it('shows plan prices from the price list', async () => {
    await renderHome()
    const pricing = document.getElementById('pricing') as HTMLElement
    expect(within(pricing).getByText('₹99')).toBeInTheDocument()
    expect(within(pricing).getByText('or ₹999 a year')).toBeInTheDocument()
    expect(within(pricing).getByText('₹1,999')).toBeInTheDocument()
    expect(within(pricing).getByText('or ₹10,000 per 6 months · ₹14,999 a year')).toBeInTheDocument()
  })

  it('shows the free-trial badge on both paid plans', async () => {
    await renderHome()
    const pricing = document.getElementById('pricing') as HTMLElement
    expect(within(pricing).getByText('3 months free')).toHaveClass('trial-badge')
    expect(within(pricing).getByText('2 months free')).toHaveClass('trial-badge')
    expect(within(pricing).getAllByText(/months free/)).toHaveLength(2)
  })

  it('falls back to "See pricing" when prices cannot be loaded', async () => {
    mocks.loadPublicPlanPrices.mockResolvedValue({ prices: [], available: false })
    await renderHome()
    const pricing = document.getElementById('pricing') as HTMLElement
    expect(within(pricing).getAllByText('See pricing')).toHaveLength(2)
    expect(within(pricing).queryByText('₹99')).not.toBeInTheDocument()
  })

  it('renders the FAQ as an accessible accordion before the final call to action', async () => {
    const { container } = await renderHome()

    const faq = container.querySelector('section#faq') as HTMLElement
    expect(faq).not.toBeNull()
    const items = faq.querySelectorAll('details')
    expect(items.length).toBeGreaterThanOrEqual(8)
    expect(items.length).toBeLessThanOrEqual(10)
    for (const item of items) expect(item.querySelector('summary')).not.toBeNull()
    expect(within(faq).getByText('Is Sea N Shore free?')).toBeInTheDocument()
    expect(within(faq).getByRole('link', { name: 'See all questions' })).toHaveAttribute('href', '/help#faq')

    const sections = [...container.querySelectorAll('main > section')].map((section) => section.id || section.className)
    expect(sections.indexOf('faq')).toBe(sections.indexOf('join') - 1)
  })

  it('links the how-to videos: one clear link by the FAQ, and "Watch" under each answer that has one', async () => {
    const { container } = await renderHome()
    const faq = container.querySelector('section#faq') as HTMLElement
    expect(within(faq).getByRole('link', { name: 'Watch how-to videos' })).toHaveAttribute('href', '/help#how-to-videos')
    const shown = [...faq.querySelectorAll('details')].map((item) => item.id.replace('landing-faq-', ''))
    const expected = shown.flatMap((id) => configuredHelpVideos().filter((video) => video.faqIds.includes(id)).map((video) => [id, `/help#video-${video.slug}`]))
    expect(expected.length).toBeGreaterThan(0)
    const links = within(faq).getAllByRole('link', { name: /^Watch: / })
    expect(links.map((link) => [link.closest('details')!.id.replace('landing-faq-', ''), link.getAttribute('href')])).toEqual(expected)
    // The structured data stays questions and answers only.
    for (const script of container.querySelectorAll('script[type="application/ld+json"]')) expect(script.textContent).not.toContain('#video-')
  })

  it('says nothing about videos when none is set up', async () => {
    mocks.noVideos = true
    const { container } = await renderHome()
    expect(within(container).queryByRole('link', { name: /^Watch/ })).toBeNull()
    expect(container.innerHTML).not.toContain('how-to-videos')
  })

  it('links every payment-gateway policy page and the FAQ from the footer', async () => {
    await renderHome()
    const footer = screen.getByRole('contentinfo')
    const hrefs = within(footer).getAllByRole('link').map((link) => link.getAttribute('href'))
    for (const href of ['/jobs', '/learn', '/events', '/community', '/pricing', '/about', '/contact', '/newsletter', '/help', '/accessibility', '/terms', '/privacy', '/refunds', '/shipping', '/copyright', '#faq', '#organizations', '#partners']) {
      expect(hrefs).toContain(href)
    }
    expect(hrefs).not.toContain('/settings#your-data')
    expect(within(footer).getByRole('link', { name: 'info@beaufortmarine.in' })).toHaveAttribute('href', 'mailto:info@beaufortmarine.in')
    const social = within(footer).getByRole('list', { name: 'Sea N Shore on social media' })
    expect(within(social).getAllByRole('link').map((link) => link.getAttribute('aria-label'))).toEqual(['LinkedIn (opens in a new tab)', 'Instagram (opens in a new tab)', 'Facebook (opens in a new tab)', 'X (opens in a new tab)'])
    const instagram = within(footer).getByRole('link', { name: 'Instagram (opens in a new tab)' })
    expect(instagram).toHaveAttribute('href', 'https://www.instagram.com/seaandshore.in')
    expect(instagram).toHaveAttribute('target', '_blank')
    expect(instagram).toHaveAttribute('rel', 'noopener noreferrer')
    expect(instagram.querySelector('svg')).toBeInTheDocument()
    expect(within(footer).getByText(`© ${new Date().getFullYear()} Sea N Shore · operated by Beaufort Marine Services LLP, Navi Mumbai, India`)).toBeInTheDocument()
    expect(within(footer).getByText(/^Photos: Unsplash/)).toHaveClass('credits')
    expect(within(footer).queryByText(/All rights reserved/)).not.toBeInTheDocument()
    expect(within(footer).getByRole('img', { name: 'Sea N Shore' })).toHaveAttribute('src', '/brand/sea-n-shore-lockup-white.webp')
    // Round H (H6): the same newsletter sign-up as the site footer, so this stays the one full footer on '/'.
    expect(within(footer).getByRole('form', { name: 'Newsletter sign-up' }).closest('.fnews')).not.toBeNull()
    expect(screen.getAllByRole('contentinfo')).toHaveLength(1)
  })

  it('uses the new ship logo in the header', async () => {
    await renderHome()
    const header = screen.getByRole('banner')
    expect(within(header).getByRole('img', { name: 'Sea N Shore' })).toHaveAttribute('src', '/brand/sea-n-shore-lockup.webp')
  })

  it('keeps content visible when IntersectionObserver is missing (tests, old browsers)', async () => {
    expect(typeof window.IntersectionObserver).toBe('undefined')
    const { container } = await renderHome()

    const root = container.querySelector('.lp') as HTMLElement
    expect(root.dataset.motion).toBe('off')
    const reveals = container.querySelectorAll('[data-reveal]')
    expect(reveals.length).toBeGreaterThan(20)
    for (const element of reveals) {
      expect(element.classList.contains('is-in') || element.classList.contains('is-seen')).toBe(false)
    }
    expect(screen.getByText('Know your fit before you apply.')).toBeVisible()
  })

  it('publishes Organization and FAQPage structured data', async () => {
    const { container } = await renderHome()
    const blocks = [...container.querySelectorAll('script[type="application/ld+json"]')].map((script) => JSON.parse(script.textContent ?? '{}'))
    expect(blocks.map((block) => block['@type'])).toEqual(['Organization', 'FAQPage'])
    expect(blocks[1].mainEntity.length).toBeGreaterThanOrEqual(8)
    // LinkedIn is the parent company's page: it sits on parentOrganization, not in Sea N Shore's own sameAs.
    expect(blocks[0].sameAs).toEqual(['https://www.instagram.com/seaandshore.in', 'https://www.facebook.com/seaandshore.in', 'https://x.com/inseaandshore'])
    expect(blocks[0].parentOrganization).toEqual({
      '@type': 'Organization',
      name: 'Beaufort Marine Services LLP',
      sameAs: 'https://www.linkedin.com/company/beaufort-marine-services',
    })
  })

  it('gives the h1 one clean sentence, with the rotating word as decoration outside it (Round H, H5)', async () => {
    const { container } = await renderHome()
    const h1 = screen.getByRole('heading', { level: 1 })
    // Search engines read the text itself: one sentence, no rotating words run together.
    expect(h1.textContent).toBe('Welcome to the global community for seafarers, shore staff, recruiters, trainers and ship managers')
    expect(h1.querySelectorAll('.sr-only')).toHaveLength(1)
    expect(container.querySelectorAll('.hero2 .sr-only')).toHaveLength(1)

    const rotator = container.querySelector('[data-rotating-words]')!
    expect(h1.contains(rotator)).toBe(false)
    expect(rotator).toHaveAttribute('aria-hidden', 'true')
    expect(rotator.querySelector('.sr-only')).toBeNull()
    // Still shown right after the h1, on the same heading line.
    expect(h1.nextElementSibling).toBe(rotator)
    expect(rotator.querySelector('.rw.on')).toHaveTextContent('seafarers')
  })

  it('has page metadata for search and sharing', () => {
    // SEO round 1 (3): owner's choice C.
    expect(metadata.title).toEqual({ absolute: 'Sea N Shore | Sea and Shore Maritime Jobs & Network' })
    expect(metadata.description).toContain('Sea and Shore')
    expect(String(metadata.description).length).toBeLessThanOrEqual(160)
  })
})

describe('landing page on phones (below 768px)', () => {
  it('shows the partners as one logo strip with "See all partners" opening the full grid in place', async () => {
    const { container } = await renderHome()
    const partners = container.querySelector('section#partners') as HTMLElement

    const strip = within(partners).getByRole('list', { name: 'Maritime companies on Sea N Shore' })
    expect(strip).toHaveClass('pstrip', 'swipe')
    expect(within(strip).getAllByRole('listitem').length).toBeGreaterThanOrEqual(6)
    // A verified logo is a link to the company's website; the image itself is decorative inside it.
    const wallem = within(strip).getByRole('link', { name: 'Visit Wallem website' })
    expect(wallem).toHaveAttribute('href', 'https://www.wallem.com/')
    expect(wallem).toHaveAttribute('target', '_blank')
    expect(wallem).toHaveAttribute('rel', 'noopener noreferrer')
    expect(wallem.querySelector('img')).toHaveAttribute('src', '/landing/logos/c_wallem.svg')

    // Owner (15 Nov): KCS and MCSS removed, so exactly 40 partners now (it read "40+" with 42).
    const seeAll = within(partners).getByRole('link', { name: /See all 40 partners/ })
    expect(seeAll).toHaveClass('pall-open')
    expect(seeAll).toHaveAttribute('href', '#partners-all')

    // The full grid is still rendered (desktop shows it; phones open it with the link above).
    const all = partners.querySelector('#partners-all') as HTMLElement
    expect(all).toHaveClass('pall')
    for (const title of ['Partners', 'Global partners', 'Companies hiring']) {
      expect(within(all).getByRole('heading', { level: 3, name: title })).toBeInTheDocument()
    }
    expect(within(all).getByRole('link', { name: 'Visit Beaufort Marine Services LLP website' })).toHaveAttribute('href', 'https://www.beaufortmarine.in/')
    // Logos without a verified website are plain images, never a broken link.
    expect(all.querySelector('img[src="/landing/logos/c_jataj.webp"]')?.closest('a')).toBeNull()
    expect(within(all).getByText('Nordships Maritime')).toBeInTheDocument()
    expect(within(all).getByRole('link', { name: 'Show fewer partners' })).toHaveAttribute('href', '#partners')
  })

  it('lays the feature cards, audiences and plans out as swipe rows', async () => {
    const { container } = await renderHome()

    const overview = container.querySelector('#features .ov-grid') as HTMLElement
    expect(overview).toHaveClass('swipe')
    expect([...overview.querySelectorAll('a.ov')].map((link) => link.getAttribute('href'))).toEqual(['#jobs', '#passport', '#learn', '#events', '#feed', '#organizations'])

    const audiences = container.querySelector('#who .aud-grid') as HTMLElement
    expect(audiences).toHaveClass('swipe')
    expect(audiences.querySelectorAll('article.who')).toHaveLength(4)

    const plans = container.querySelector('#pricing .prices') as HTMLElement
    expect(plans).toHaveClass('swipe')
    expect(plans.querySelectorAll('.price')).toHaveLength(3)
    expect(plans.querySelector('.price.pop')).toHaveTextContent('Creator Pro')
  })

  it('collapses the footer link groups into tap-to-open rows and keeps contact and social visible', async () => {
    await renderHome()
    const footer = screen.getByRole('contentinfo')
    const groups = within(footer).getByRole('navigation', { name: 'Footer links' })
    expect(groups).toHaveClass('fgroups')
    const details = groups.querySelectorAll('details')
    expect([...details].map((item) => item.querySelector('summary')?.textContent)).toEqual(['Product', 'Company', 'Help & legal'])
    for (const item of details) expect(item).not.toHaveAttribute('open')
    const hrefs = within(groups).getAllByRole('link', { hidden: true }).map((link) => link.getAttribute('href'))
    for (const href of ['/jobs', '/learn', '/events', '/community', '/pricing', '/about', '/contact', '/newsletter', '/help', '/accessibility', '/terms', '/privacy', '/refunds', '/shipping', '/copyright', '#faq', '#organizations', '#partners']) {
      expect(hrefs).toContain(href)
    }
    // Desktop columns are unchanged and marked so phones can hide them.
    for (const name of ['Product', 'Company', 'Help & legal']) {
      expect(within(footer).getByRole('navigation', { name })).toHaveClass('fnav')
    }
    expect(within(footer).getByRole('link', { name: 'info@beaufortmarine.in' }).closest('.fnav')).toBeNull()
  })

  it('keeps the phone rules in one max-width 767.98px block with scroll-snap rows and :target partners', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'src/components/marketing/landing/landing.css'), 'utf8')
    const start = css.indexOf('@media (max-width:767.98px){')
    expect(start).toBeGreaterThan(0)
    const phone = css.slice(start)
    expect(phone).toMatch(/\.lp \.swipe\{display:flex;[^}]*overflow-x:auto;[^}]*scroll-snap-type:x mandatory/)
    expect(phone).toMatch(/\.lp \.swipe > \*\{[^}]*scroll-snap-align:start/)
    expect(phone).toContain('.lp .pall{display:none')
    expect(phone).toContain('.lp .pall:target{display:block}')
    expect(phone).toContain('.lp .sns.mpanel,.lp .sns.pdfchip,.lp .sns.certchip{display:none}')
    expect(phone).toContain('.lp .ticks li:nth-child(n+4){display:none}')
    expect(phone).toContain('.lp .sns .cmts{display:none}')
    expect(phone).toContain('.lp .aud .steps{display:none}')
    expect(phone).toContain('.lp .prices > .price.pop{order:-1}')
    expect(phone).toContain('.lp footer .fnav{display:none}')
    // Outside the phone block the phone-only pieces are hidden, so desktop is unchanged.
    expect(css.slice(0, start)).toContain('.lp .pstrip,.lp .pall-open,.lp .pall-close,.lp .fgroups{display:none}')
  })
})

describe('landing page source contract', () => {
  const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), 'utf8')

  it('keeps every landing animation inside the motion folder', () => {
    const dir = path.join(process.cwd(), 'src/components/marketing/landing')
    for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.tsx'))) {
      const source = read(`src/components/marketing/landing/${file}`)
      expect(source, file).not.toMatch(/IntersectionObserver|requestAnimationFrame|framer-motion/)
    }
  })

  it('scopes every landing style under .lp', () => {
    const css = read('src/components/marketing/landing/landing.css').replace(/\/\*[\s\S]*?\*\//g, '')
    const selectors = css
      .replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '')
      .replace(/@media[^{]+\{/g, '')
      .split('}')
      .map((chunk) => chunk.split('{')[0]?.trim())
      .filter(Boolean)
    for (const selector of selectors) {
      for (const part of selector.split(',')) {
        expect(part.trim(), part).toMatch(/^(\.lp\b|html:has\(\.lp\))/)
      }
    }
  })
})

describe('landing trial badge and FAQ from 1 Jan 2027 (auto-pay trials, PR 4)', () => {
  it('shows "1 month free" and the auto-pay trial answer, computed on the request', async () => {
    vi.setSystemTime(new Date('2026-12-31T18:30:00.000Z'))
    await renderHome()
    const pricing = document.getElementById('pricing') as HTMLElement
    expect(within(pricing).getAllByText('1 month free')).toHaveLength(2)
    expect(within(pricing).getAllByText('1 month free')[0]).toHaveClass('trial-badge')
    expect(document.body).toHaveTextContent('Creator Pro and Organization Pro each come with a one-month free trial')
    expect(document.body).not.toHaveTextContent(/no payment details|[23] months free|first [23] months are free/i)
  })
})
