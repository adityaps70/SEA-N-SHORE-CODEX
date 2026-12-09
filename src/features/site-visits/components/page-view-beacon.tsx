'use client'

import { usePathname } from 'next/navigation'
import { useEffect, useRef } from 'react'

/**
 * SEO round 1 (9): tells our own server that a page was viewed (features/site-visits). No cookies and no outside
 * service; the server keeps no IP address. The referrer is sent only with the first page of a visit, since later
 * pages are moves inside the site. Automated browsers are not counted.
 */
export function PageViewBeacon() {
  const pathname = usePathname()
  const first = useRef(true)

  useEffect(() => {
    if (!pathname || navigator.webdriver) return
    const body = JSON.stringify({ p: pathname, r: first.current ? document.referrer : '' })
    first.current = false
    try {
      const sent = typeof navigator.sendBeacon === 'function'
        && navigator.sendBeacon('/api/metrics/page-view', new Blob([body], { type: 'text/plain' }))
      if (!sent) void fetch('/api/metrics/page-view', { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => undefined)
    } catch {
      // Counting is best effort.
    }
  }, [pathname])

  return null
}
