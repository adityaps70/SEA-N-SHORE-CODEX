'use client'

import { forwardRef, type ComponentProps } from 'react'
import IntentLink from '@/components/navigation/intent-link'
import { useInAppView } from './context'
import { appViewLinkTarget } from './paths'

type AppViewAwareLinkProps = ComponentProps<typeof IntentLink>

/**
 * The link used by the pages that have an app-view copy (Terms, Privacy, Copyright, Help, Contact and the policy
 * components they share). On the website it is exactly the site's IntentLink. In the app view (inside AppViewProvider)
 * a link to a page that sells becomes its words as plain text, and a link to a page with an app-view copy goes to that
 * copy; see appViewLinkTarget in ./paths.ts.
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

export default AppViewAwareLink
