'use client'

import { useState, useTransition } from 'react'
import { setFoundingBadgeHiddenAction } from '../founding-badge-actions'
import { FoundingMemberBadge } from './founding-member-badge'

/** Plan & billing, Founding Members only: show or hide the badge next to their name (owner, 28 Dec 2026). */
export function FoundingBadgeVisibility({ initialHidden }: { initialHidden: boolean }) {
  const [hidden, setHidden] = useState(initialHidden)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  function change(nextHidden: boolean) {
    setError(null)
    startTransition(async () => {
      const result = await setFoundingBadgeHiddenAction(nextHidden)
      if (result.ok) setHidden(result.hidden)
      else setError(result.error)
    })
  }

  return (
    <section aria-labelledby="founding-badge-heading" className="rounded-2xl border border-mist-100 bg-white p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="founding-badge-heading" className="font-bold text-navy-950">Your Founding Member badge</h2>
        <FoundingMemberBadge />
      </div>
      <p className="mt-1 text-sm leading-6 text-muted">
        {hidden
          ? 'Hidden. Other members don’t see the badge next to your name.'
          : 'Shown next to your name on your profile, posts, comments and in search.'}
      </p>
      <label className="mt-3 inline-flex cursor-pointer items-center gap-2 text-sm font-semibold text-navy-950">
        <input
          type="checkbox"
          checked={!hidden}
          disabled={pending}
          onChange={(event) => change(!event.target.checked)}
          className="size-4 accent-ocean-700"
        />
        Show my Founding Member badge
      </label>
      {error ? <p role="alert" className="mt-2 text-sm text-red-700">{error}</p> : null}
    </section>
  )
}
