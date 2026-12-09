import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/components/brand/wordmark', () => ({ Wordmark: () => <span>Sea N Shore</span> }))
vi.mock('@/features/newsletter/components/newsletter-footer-signup', () => ({
  NewsletterFooterSignup: () => <form aria-label="Newsletter sign-up" />,
}))

import { FOOTER_LINK_GROUPS, FooterSocialIcons, footerBottomLine, footerLinks } from './app-footer'
import { RailFooter, railKeyLinks } from './rail-footer'
import { SiteFooter } from './site-footer'

afterEach(() => cleanup())

function source(path: string) {
  return readFileSync(join(process.cwd(), path), 'utf8')
}

const ALL_LINKS = footerLinks({ signedIn: true })
const BOTTOM_LINE = `© ${new Date().getFullYear()} Sea N Shore · operated by Beaufort Marine Services LLP, Navi Mumbai, India`

function expectSocialIcons(root: HTMLElement) {
  const social = within(root).getByRole('list', { name: 'Sea N Shore on social media' })
  const links = within(social).getAllByRole('link')
  expect(links.map((link) => link.getAttribute('aria-label'))).toEqual([
    'LinkedIn (opens in a new tab)',
    'Instagram (opens in a new tab)',
    'Facebook (opens in a new tab)',
    'X (opens in a new tab)',
  ])
  expect(links.map((link) => link.getAttribute('href'))).toEqual([
    'https://www.linkedin.com/company/beaufort-marine-services',
    'https://www.instagram.com/seaandshore.in',
    'https://www.facebook.com/seaandshore.in',
    'https://x.com/inseaandshore',
  ])
  for (const link of links) {
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    // Icons, not text: the only name comes from the aria-label.
    expect(link.textContent).toBe('')
    expect(link.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  }
}

describe('footer building blocks', () => {
  it('groups the links as Product, Company and Help & legal', () => {
    expect(FOOTER_LINK_GROUPS.map((group) => group.title)).toEqual(['Product', 'Company', 'Help & legal'])
    expect(FOOTER_LINK_GROUPS.map((group) => group.links.map((link) => link.label))).toEqual([
      ['Jobs', 'Learn', 'Events', 'Community', 'Pricing'],
      ['About', 'Contact us', 'Newsletter'],
      ['Help', 'Accessibility', 'Terms', 'Privacy Policy', 'Refunds & cancellation', 'Shipping & delivery', 'Copyright & IP', 'Your data & privacy'],
    ])
  })

  it('builds the one quiet bottom line from the business details', () => {
    expect(footerBottomLine(2026)).toBe('© 2026 Sea N Shore · operated by Beaufort Marine Services LLP, Navi Mumbai, India')
    expect(footerBottomLine()).toBe(BOTTOM_LINE)
  })

  it('renders the configured social profiles as named icon links opening in a new tab', () => {
    const { container } = render(<FooterSocialIcons />)
    expectSocialIcons(container)
  })
})

// Round H (H6): the compact AppFooter was replaced by the one full SiteFooter; members keep the same rules.
describe('SiteFooter for members (end-of-content footer)', () => {
  it('shows the three link groups with every footer link, the social icons, the newsletter box and the bottom line', () => {
    render(<SiteFooter signedIn />)

    const nav = screen.getByRole('navigation', { name: 'Footer' })
    expect(within(nav).getAllByRole('heading').map((heading) => heading.textContent)).toEqual(['Product', 'Company', 'Help & legal'])
    for (const link of ALL_LINKS) {
      expect(within(nav).getByRole('link', { name: link.label })).toHaveAttribute('href', link.href)
    }
    expect(within(nav).getAllByRole('link')).toHaveLength(ALL_LINKS.length)
    expect(within(nav).getByRole('link', { name: 'Your data & privacy' })).toHaveAttribute('href', '/settings#your-data')

    expectSocialIcons(screen.getByRole('contentinfo'))
    expect(within(screen.getByRole('contentinfo')).getByRole('form', { name: 'Newsletter sign-up' })).toBeInTheDocument()
    expect(screen.getByText(BOTTOM_LINE)).toBeVisible()
    expect(screen.queryByText(/all rights reserved/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/is operated by/)).not.toBeInTheDocument()
    expect(screen.queryByText(/User-generated content/)).not.toBeInTheDocument()
  })

  it('hides itself at the rail breakpoint when the page renders a rail footer', () => {
    const { container } = render(<SiteFooter signedIn />)
    const footer = container.querySelector('footer')
    expect(footer).toHaveClass('lg:group-has-data-[rail-footer=lg]/shell:hidden', 'xl:group-has-data-[rail-footer=xl]/shell:hidden')
  })

  it('is hidden on phones, where the same links sit at the bottom of the side drawer', () => {
    const { container } = render(<SiteFooter signedIn />)
    expect(container.querySelector('footer')).toHaveClass('max-md:hidden')
    expect(source('src/components/navigation/side-drawer.tsx')).toContain('drawerFooterLinks()')
    expect(source('src/components/navigation/side-drawer.tsx')).toContain('footerBottomLine()')
    expect(source('src/components/navigation/side-drawer.tsx')).toContain('<FooterSocialIcons')
  })
})

describe('RailFooter (compact right-rail footer)', () => {
  it('shows a few key links, then every link behind a "More" disclosure, social icons and the bottom line', () => {
    const { container } = render(<RailFooter visibleFrom="lg" />)
    const footer = container.querySelector('footer') as HTMLElement
    expect(footer).toHaveAttribute('data-rail-footer', 'lg')
    expect(footer).toHaveClass('hidden', 'lg:block')

    expect(railKeyLinks().map((link) => link.label)).toEqual(['Help', 'Terms', 'Privacy Policy', 'Contact us', 'Pricing'])
    const nav = within(footer).getByRole('navigation', { name: 'Footer links' })
    const keyList = nav.querySelector('ul') as HTMLElement
    expect(within(keyList).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/help', '/terms', '/privacy', '/contact', '/pricing'])

    const more = within(nav).getByRole('button', { name: 'More' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    const panel = document.getElementById(more.getAttribute('aria-controls') as string) as HTMLElement
    expect(panel).not.toBeVisible()
    expect(within(panel).getAllByRole('heading', { hidden: true }).map((heading) => heading.textContent)).toEqual(['Product', 'Company', 'Help & legal'])
    for (const link of ALL_LINKS) {
      expect(within(panel).getByRole('link', { name: link.label, hidden: true })).toHaveAttribute('href', link.href)
    }

    expectSocialIcons(footer)
    expect(within(footer).getByText(BOTTOM_LINE)).toBeInTheDocument()
    expect(within(footer).queryByText(/is operated by/)).not.toBeInTheDocument()
  })

  it('is never sticky: it sits in the rail flow on the page background, with room for the Messaging dock (round F)', () => {
    const { container } = render(<RailFooter visibleFrom="xl" />)
    const footer = container.querySelector('footer') as HTMLElement
    expect(footer).not.toHaveClass('sticky')
    expect(footer).not.toHaveClass('bottom-0')
    expect(footer).toHaveClass('bg-mist-50', 'pb-16')
    expect(source('src/components/navigation/rail-footer.tsx')).not.toMatch(/className=.*\bsticky\b/)
  })

  it('"More" opens downward with aria-expanded, and Escape closes it and returns focus', () => {
    render(<RailFooter visibleFrom="xl" />)
    const more = screen.getByRole('button', { name: 'More' })
    const panel = document.getElementById(more.getAttribute('aria-controls') as string) as HTMLElement
    fireEvent.click(more)
    expect(more).toHaveAttribute('aria-expanded', 'true')
    expect(panel).toBeVisible()
    expect(panel.compareDocumentPosition(more) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    expect(within(panel).getByRole('link', { name: 'About' })).toBeVisible()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    expect(panel).not.toBeVisible()
    expect(more).toHaveFocus()

    fireEvent.click(more)
    fireEvent.click(more)
    expect(more).toHaveAttribute('aria-expanded', 'false')
  })

  it('defaults to the xl breakpoint used by the home feed rail', () => {
    const { container } = render(<RailFooter />)
    expect(container.querySelector('footer')).toHaveAttribute('data-rail-footer', 'xl')
    expect(container.querySelector('footer')).toHaveClass('xl:block')
  })

  it('is rendered at the end of every right rail, with the breakpoint of that rail', () => {
    expect(source('src/features/feed/components/feed-layout.tsx')).toContain('<RailFooter visibleFrom="xl" />')
    expect(source('src/app/(app)/activities/page.tsx')).toContain('<RailFooter visibleFrom="xl" />')
    expect(source('src/app/(app)/profile/page.tsx')).toContain('<RailFooter visibleFrom="lg" />')
    expect(source('src/app/(public)/people/[slug]/page.tsx')).toContain('<RailFooter visibleFrom="lg" />')
    expect(source('src/app/(public)/jobs/[id]/page.tsx')).toContain('<RailFooter visibleFrom="lg" />')
  })

  // Round H (H6): the (app), (public) and (marketing) layouts share one MemberChrome, which holds the
  // site footer, the group/shell hook, the phone padding and the chrome props once for all three.
  it('keeps the site footer in the one signed-in shell, which provides the group/shell hook', () => {
    const chrome = source('src/components/navigation/member-chrome.tsx')
    expect(chrome).toContain('group/shell')
    expect(chrome).toContain('<SiteFooter signedIn />')
    // Clears the fixed mobile bottom navigation, including the iPhone home indicator,
    // and drops that padding on full-screen routes, where the tab bar is not shown.
    expect(chrome).toContain('pb-[calc(4.5rem+env(safe-area-inset-bottom))]')
    expect(chrome).toContain('has-[[data-phone-tabbar=off]]:pb-0')
    // One set of chrome props (so organizations reach the account menu everywhere).
    for (const helper of ['appHeaderProps(chrome)', 'mobileAppHeaderProps(chrome)', 'mobileNavProps(chrome)']) {
      expect(chrome).toContain(helper)
    }
    for (const layout of ['src/app/(app)/layout.tsx', 'src/app/(public)/layout.tsx', 'src/app/(marketing)/layout.tsx']) {
      expect(source(layout)).toMatch(/<MemberChrome\s+viewerId=/)
    }
    // Signed-out shells keep the hook too, so the site footer never repeats a rail footer's links.
    expect(source('src/app/(public)/layout.tsx')).toContain('<div className="group/shell min-h-screen bg-mist-50">')
    expect(source('src/app/(marketing)/marketing-chrome.tsx')).toContain('<div className="group/shell min-h-screen bg-mist-50">')
    // Phones: 16px page padding all round; md and wider keep py-6.
    expect(source('src/app/(app)/layout.tsx')).toContain('px-4 py-4 md:py-6')
  })
})
