'use client'

import { LoaderCircle, Search } from 'lucide-react'
import { useRouter } from 'next/navigation'
import { useEffect, useRef, useState, useTransition } from 'react'
import { buttonClass } from '@/components/ui/interactive-styles'

/** How long after the last keystroke the results update. */
export const NETWORK_SEARCH_DEBOUNCE_MS = 300

/**
 * UX fixes (I): the My Network people searches update as the member types, like the /search field (LivePageSearch):
 * 300 ms after the last keystroke the URL is replaced (router.replace, so back and forward still work) and the server
 * renders the new results. Enter (and the Search button) still searches at once. Without JavaScript the form submits
 * as a normal GET to /network. UI only: the same `q` (and tab, sort, view) the page always read.
 */
export function NetworkLiveSearch({
  id,
  tab,
  initialQuery,
  label,
  placeholder,
  hidden = {},
  variant,
}: {
  id: string
  tab: string
  initialQuery: string
  /** Accessible name of the search field. */
  label: string
  placeholder: string
  /** Extra parameters the page keeps (sort, view). */
  hidden?: Record<string, string | undefined>
  /** "hero": the Discover banner field (no button); "inline": a tab's field with a Search button. */
  variant: 'hero' | 'inline'
}) {
  const router = useRouter()
  const [text, setText] = useState(initialQuery)
  // The query this field last searched for, and the page's query it last saw: when the page's query changes for
  // another reason (Clear search, back / forward), the field shows it; its own searches never reset what is typed.
  const [sent, setSent] = useState(initialQuery)
  const [seenQuery, setSeenQuery] = useState(initialQuery)
  if (initialQuery !== seenQuery) {
    setSeenQuery(initialQuery)
    if (initialQuery !== sent) {
      setText(initialQuery)
      setSent(initialQuery)
    }
  }
  const [pending, startTransition] = useTransition()
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  function navigate(value: string) {
    const params = new URLSearchParams({ tab })
    for (const [key, entry] of Object.entries(hidden)) if (entry) params.set(key, entry)
    const query = value.trim()
    if (query) params.set('q', query)
    setSent(query)
    startTransition(() => router.replace(`/network?${params.toString()}`, { scroll: false }))
  }

  const hintId = `${id}-hint`
  const input = (
    <input
      id={id}
      name="q"
      type="search"
      enterKeyHint="search"
      autoComplete="off"
      value={text}
      maxLength={100}
      placeholder={placeholder}
      aria-describedby={hintId}
      onChange={(event) => {
        const value = event.target.value
        setText(value)
        if (timer.current) clearTimeout(timer.current)
        timer.current = setTimeout(() => navigate(value), NETWORK_SEARCH_DEBOUNCE_MS)
      }}
      className={variant === 'hero'
        ? 'min-h-12 w-full rounded-xl bg-mist-50 py-3 pl-11 pr-10 text-sm text-ink outline-none placeholder:text-muted focus:bg-white focus:ring-1 focus:ring-teal-200'
        : 'min-h-11 w-full rounded-xl border border-mist-100 bg-white py-2.5 pl-10 pr-9 text-sm text-ink outline-none placeholder:text-muted focus:border-ocean-400'}
    />
  )
  const spinner = pending
    ? <LoaderCircle aria-hidden="true" className={`absolute top-1/2 size-4 -translate-y-1/2 animate-spin text-muted ${variant === 'hero' ? 'right-6' : 'right-3'}`} />
    : null
  const status = (
    <>
      <p id={hintId} className="sr-only">Results update as you type.</p>
      <p role="status" aria-live="polite" className="sr-only">{pending ? 'Updating results' : ''}</p>
    </>
  )

  return (
    <form
      action="/network"
      method="get"
      role="search"
      onSubmit={(event) => {
        event.preventDefault()
        if (timer.current) clearTimeout(timer.current)
        navigate(text)
      }}
      className={variant === 'hero' ? 'relative mt-4 max-w-2xl rounded-2xl bg-white p-2' : 'flex w-full max-w-xl items-center gap-2'}
    >
      <input type="hidden" name="tab" value={tab} />
      {Object.entries(hidden).map(([key, entry]) => (entry ? <input key={key} type="hidden" name={key} value={entry} /> : null))}
      {variant === 'hero' ? (
        <>
          <label htmlFor={id} className="sr-only">{label}</label>
          <Search aria-hidden="true" className="pointer-events-none absolute left-6 top-1/2 size-4 -translate-y-1/2 text-muted" />
          {input}
          {spinner}
          {status}
        </>
      ) : (
        <>
          <div className="relative flex-1">
            <label htmlFor={id} className="sr-only">{label}</label>
            <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted" />
            {input}
            {spinner}
            {status}
          </div>
          <button type="submit" className={buttonClass()}>Search</button>
        </>
      )}
    </form>
  )
}
