'use client'

import { forwardRef, type ComponentProps, type ReactNode } from 'react'
import IntentLink from '@/components/navigation/intent-link'
import { useInAppView } from './context'
import { appViewLinkTarget } from './paths'

type AppViewAwareLinkProps = ComponentProps<typeof IntentLink>

/**
 * The link used by the pages that have an app-view copy (Terms, Privacy, Copyright, Help, Contact and the policy
 * components they share). On the website it is exactly the site's IntentLink. In the app view (inside AppViewProvider)
 * a link to a page with an app-view copy goes to that copy, and every other link becomes its words as plain text; see
 * appViewLinkTarget in ./paths.ts.
 */
export const AppViewAwareLink = forwardRef<HTMLAnchorElement, AppViewAwareLinkProps>(function AppViewAwareLink(
  { href, children, ...props },
  ref,
) {
  const inAppView = useInAppView()
  if (!inAppView || typeof href !== 'string') {
    return <IntentLink ref={ref} href={href} {...props}>{children}</IntentLink>
  }
  const target = appViewLinkTarget(href)
  if (target.kind === 'text') return <span data-app-view-text="">{children}</span>
  return <IntentLink ref={ref} href={target.href} {...props}>{children}</IntentLink>
})

/**
 * A plain anchor (another site, email or phone) for the same pages: on the website exactly `<a>`; in the app view an
 * email or phone link stays, and a link to another site becomes its words as plain text.
 */
export function AppViewAwareAnchor({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  const inAppView = useInAppView()
  if (inAppView && appViewLinkTarget(href).kind === 'text') return <span data-app-view-text="">{children}</span>
  return <a href={href} className={className}>{children}</a>
}

export default AppViewAwareLink
