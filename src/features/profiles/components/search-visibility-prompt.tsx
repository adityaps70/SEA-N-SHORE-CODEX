'use client'

import Link from 'next/link'
import { useState, useSyncExternalStore, useTransition } from 'react'
import { Search } from 'lucide-react'
import { primaryButtonClass } from '@/components/ui/interactive-styles'
import { cn } from '@/lib/cn'
import { setPrivacyPreference } from '../privacy-actions'

/**
 * SEO round 1 (7): on the member's own profile, while search engines are asked not to list it, a short invitation
 * to switch "Let search engines show my profile" on. It is the member's choice: "Not now" hides the card on this
 * device, and Settings › Privacy turns it off again at any time.
 */
export const SEARCH_PROMPT_DISMISSED_KEY = 'sns:search-visibility-prompt-dismissed'

function subscribe(onChange: () => void) {
  window.addEventListener('storage', onChange)
  return () => window.removeEventListener('storage', onChange)
}

function dismissedOnThisDevice() {
  try {
    return window.localStorage.getItem(SEARCH_PROMPT_DISMISSED_KEY) === '1'
  } catch {
    return false
  }
}

export function SearchVisibilityPrompt() {
  // Hidden while rendering on the server, so a member who said "Not now" never sees it flash.
  const dismissed = useSyncExternalStore(subscribe, dismissedOnThisDevice, () => true)
  const [hidden, setHidden] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  if ((dismissed || hidden) && !done) return null

  function turnOn() {
    setError(null)
    startTransition(async () => {
      const result = await setPrivacyPreference('allowSearchIndexing', true)
      if (result.ok) setDone(true)
      else setError(result.error)
    })
  }

  function notNow() {
    try {
      window.localStorage.setItem(SEARCH_PROMPT_DISMISSED_KEY, '1')
    } catch {
      // Private browsing: hide it for this visit only.
    }
    setHidden(true)
  }

  return (
    <section aria-labelledby="search-visibility-heading" className="rounded-2xl border border-ocean-100 bg-ocean-50 p-4 sm:p-5 max-md:mx-0">
      <div className="flex items-start gap-3">
        <Search aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ocean-700" />
        <div className="min-w-0 flex-1">
          <h2 id="search-visibility-heading" className="text-[15px] font-semibold text-navy-950">
            {done ? 'Your profile can now appear in Google' : 'Let recruiters find you on Google?'}
          </h2>
          {done ? (
            <p role="status" className="mt-1 text-sm leading-6 text-navy-900">
              Search engines may now show your public profile. It can take a few weeks to appear. You can turn this off in{' '}
              <Link href="/settings/privacy" className="font-semibold text-ocean-700 hover:underline">Settings › Privacy</Link>.
            </p>
          ) : (
            <>
              <p className="mt-1 text-sm leading-6 text-navy-900">
                Your profile is hidden from search engines. Switch this on and people searching your name, rank or company can find your
                public profile. Contact details follow your own privacy settings. It&apos;s your choice, and you can change it any time.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" onClick={turnOn} disabled={pending} className={cn(primaryButtonClass, 'min-h-11 px-4')}>
                  {pending ? 'Saving…' : 'Show my profile on search engines'}
                </button>
                <button type="button" onClick={notNow} disabled={pending} className="min-h-11 rounded-full px-4 text-sm font-semibold text-navy-900 hover:bg-white">
                  Not now
                </button>
              </div>
              {error ? <p role="alert" className="mt-2 text-sm text-red-700">{error}</p> : null}
            </>
          )}
        </div>
      </div>
    </section>
  )
}
