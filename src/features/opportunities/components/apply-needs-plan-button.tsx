'use client'

import Link from 'next/link'
import { useCallback, useState } from 'react'
import { buttonClass } from '@/components/ui/interactive-styles'
import { BottomSheet } from '@/components/ui/mobile-sheet'
import { APPLY_COPY, INTEREST_COPY } from '../wording'

/** The same "I'm interested" button for a member who cannot apply yet: it says what is needed and where to get it. */
export function ApplyNeedsPlanButton({ text, link, href }: { text: string; link: string; href: string }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={`${buttonClass({ size: 'md' })} w-full`}>{INTEREST_COPY.button}</button>
      <BottomSheet open={open} onClose={close} title={APPLY_COPY.title}>
        <div className="grid gap-4 p-1">
          <p className="text-[15px] leading-6 text-ink">{APPLY_COPY.rule}</p>
          <p className="text-[15px] leading-6 text-ink">{text}</p>
          <Link href={href} className={buttonClass({ size: 'md' })}>{link}</Link>
        </div>
      </BottomSheet>
    </>
  )
}
