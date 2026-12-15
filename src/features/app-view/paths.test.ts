import { describe, expect, it } from 'vitest'
import { APP_VIEW_PAGES, appViewLinkTarget, isSalesHref } from './paths'

describe('app view: links to pages that sell become plain text', () => {
  it.each(['/pricing', '/pricing#creator-pro', '/pricing?plan=creator_pro', '/checkout', '/checkout/abc', '/plans', '/plans/', '/payments/return', '/settings/billing', '/settings/billing/organizations/123', '/upgrade', '/PRICING'])(
    '%s sells',
    (href) => {
      expect(isSalesHref(href)).toBe(true)
      expect(appViewLinkTarget(href)).toEqual({ kind: 'text' })
    },
  )

  it.each(['/pricing-faq', '/planner', '/settings', '/settings#your-data', '/refunds', '/shipping', '/help/requests', 'https://example.com/pricing', 'mailto:info@example.com', '#payments', '//evil.example/pricing'])(
    '%s does not',
    (href) => {
      expect(isSalesHref(href)).toBe(false)
      expect(appViewLinkTarget(href)).toEqual({ kind: 'link', href })
    },
  )
})

describe('app view: links between app-view pages stay in the app view', () => {
  it('maps Terms, Privacy, Copyright, Help and Contact to their /app-view copies', () => {
    expect(APP_VIEW_PAGES).toEqual({
      '/terms': '/app-view/terms',
      '/privacy': '/app-view/privacy',
      '/copyright': '/app-view/copyright',
      '/help': '/app-view/help',
      '/contact': '/app-view/contact',
    })
  })

  it('keeps the query string and fragment', () => {
    expect(appViewLinkTarget('/privacy#your-rights')).toEqual({ kind: 'link', href: '/app-view/privacy#your-rights' })
    expect(appViewLinkTarget('/contact?topic=account#contact-form')).toEqual({ kind: 'link', href: '/app-view/contact?topic=account#contact-form' })
    expect(appViewLinkTarget('/terms')).toEqual({ kind: 'link', href: '/app-view/terms' })
  })

  it('leaves pages without an app-view copy as they are', () => {
    expect(appViewLinkTarget('/help/requests')).toEqual({ kind: 'link', href: '/help/requests' })
    expect(appViewLinkTarget('/refunds')).toEqual({ kind: 'link', href: '/refunds' })
  })
})
