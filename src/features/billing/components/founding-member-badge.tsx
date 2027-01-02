'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { Crown } from 'lucide-react'

/**
 * The "Founding Member" badge next to a member's name (owner, 28-29 Dec 2026): just a symbol, an amber circle with a
 * crown. Hovering or clicking (tapping on a phone) shows the words "Founding Member" and a short note. It must never be
 * mistaken for the verified tick (a teal/ocean check with no circle fill): amber, a crown, never a check.
 */

export const FOUNDING_MEMBER_BADGE_LABEL = 'Founding Member'
export const FOUNDING_MEMBER_BADGE_NOTE = 'Backed Sea N Shore with the lifetime plan. Not a verification.'

const SIZES = {
  sm: { circle: 'size-5', icon: 'size-3' },
  md: { circle: 'size-7', icon: 'size-4' },
} as const

export function FoundingMemberBadge({ size = 'sm', className = '' }: { size?: keyof typeof SIZES; className?: string }) {
  const [pinned, setPinned] = useState(false)
  const [hovered, setHovered] = useState(false)
  const open = pinned || hovered
  const tipId = useId()
  const wrapperRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!pinned) return
    function onPointer(event: PointerEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) setPinned(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setPinned(false)
    }
    document.addEventListener('pointerdown', onPointer)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      document.removeEventListener('keydown', onKey)
    }
  }, [pinned])

  return (
    <span
      ref={wrapperRef}
      className={`relative inline-flex align-middle ${className}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        aria-label={FOUNDING_MEMBER_BADGE_LABEL}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setPinned((value) => !value)
        }}
        onFocus={() => setHovered(true)}
        onBlur={() => setHovered(false)}
        className={`inline-grid ${SIZES[size].circle} cursor-pointer place-items-center rounded-full bg-amber-100 ring-1 ring-amber-300 transition hover:bg-amber-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-amber-500`}
      >
        <Crown aria-hidden="true" className={`${SIZES[size].icon} text-amber-700`} />
      </button>
      <span
        id={tipId}
        role="tooltip"
        hidden={!open}
        className="absolute left-1/2 top-full z-30 mt-1.5 w-max max-w-56 -translate-x-1/2 rounded-lg bg-navy-950 px-2.5 py-1.5 text-left text-xs font-normal leading-5 text-white shadow-lg"
      >
        <span className="block font-semibold">{FOUNDING_MEMBER_BADGE_LABEL}</span>
        <span className="block text-white/80">{FOUNDING_MEMBER_BADGE_NOTE}</span>
      </span>
    </span>
  )
}
