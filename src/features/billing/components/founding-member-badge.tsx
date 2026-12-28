'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { Crown } from 'lucide-react'

/**
 * The "Founding Member" badge next to a member's name (owner, 28 Dec 2026). It must never be mistaken for the
 * verified tick (a teal/ocean BadgeCheck icon with no text): this is an amber pill with a crown and the words, and
 * tapping it explains what it means, including that it is not a verification.
 */

export const FOUNDING_MEMBER_BADGE_LABEL = 'Founding Member'
export const FOUNDING_MEMBER_BADGE_NOTE =
  'One of the first members to back Sea N Shore with the lifetime Founding Member plan. This badge is not a verification: it does not confirm who this person is.'

const SIZES = {
  sm: 'gap-0.5 px-1.5 py-px text-xs',
  md: 'gap-1 px-2 py-0.5 text-sm',
} as const

export function FoundingMemberBadge({ size = 'sm', className = '' }: { size?: keyof typeof SIZES; className?: string }) {
  const [open, setOpen] = useState(false)
  const noteId = useId()
  const wrapperRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    function onPointer(event: PointerEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) setOpen(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <span ref={wrapperRef} className={`relative inline-flex align-middle ${className}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={noteId}
        aria-label={`${FOUNDING_MEMBER_BADGE_LABEL}: what this means`}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setOpen((value) => !value)
        }}
        className={`inline-flex cursor-pointer items-center whitespace-nowrap rounded-full border border-amber-300 bg-amber-50 font-semibold leading-tight text-amber-900 transition hover:bg-amber-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-amber-500 ${SIZES[size]}`}
      >
        <Crown aria-hidden="true" className={size === 'md' ? 'size-3.5 text-amber-600' : 'size-3 text-amber-600'} />
        {FOUNDING_MEMBER_BADGE_LABEL}
      </button>
      <span
        id={noteId}
        role="note"
        hidden={!open}
        className="absolute left-0 top-full z-30 mt-1.5 w-64 max-w-[80vw] rounded-xl border border-amber-200 bg-white p-3 text-left text-xs font-normal leading-5 text-ink shadow-lg"
      >
        <span className="mb-1 flex items-center gap-1 font-semibold text-amber-900">
          <Crown aria-hidden="true" className="size-3.5 text-amber-600" />
          {FOUNDING_MEMBER_BADGE_LABEL}
        </span>
        {FOUNDING_MEMBER_BADGE_NOTE}
      </span>
    </span>
  )
}
