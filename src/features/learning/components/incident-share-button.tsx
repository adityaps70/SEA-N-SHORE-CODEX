'use client'

import { Check, Share2 } from 'lucide-react'
import { useState } from 'react'

/** Incidents (26 Dec): the phone's share sheet where there is one, else the address is copied. */
export function IncidentShareButton({ title, path }: { title: string; path: string }) {
  const [copied, setCopied] = useState(false)

  async function share() {
    const url = new URL(path, window.location.origin).toString()
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, url })
        return
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return
      }
    }
    try {
      await navigator.clipboard?.writeText(url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // Nothing to do: the address is in the browser's bar.
    }
  }

  return (
    <button
      type="button"
      onClick={() => void share()}
      className="inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 rounded-xl border border-mist-200 bg-white px-4 text-sm font-bold text-navy-950 transition hover:border-teal-300 hover:bg-teal-50"
    >
      {copied ? <Check aria-hidden="true" className="size-4 text-emerald-700" /> : <Share2 aria-hidden="true" className="size-4 text-teal-700" />}
      {copied ? 'Link copied' : 'Share'}
    </button>
  )
}
