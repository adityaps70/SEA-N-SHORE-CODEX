'use client'

import { UserMinus } from 'lucide-react'
import { BottomSheet } from '@/components/ui/mobile-sheet'

/**
 * UX fixes (J): "Remove connection" asks first, with the same confirmation step as removing someone from an
 * organization's team (a bottom sheet on phones, a dialog on desktop). Nothing changes until Remove is chosen.
 */
export function RemoveConnectionConfirm({
  open,
  name,
  onCancel,
  onConfirm,
}: {
  open: boolean
  /** The other member's name, when the surface knows it. */
  name?: string
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <BottomSheet
      open={open}
      onClose={onCancel}
      title={name ? `Remove your connection with ${name}?` : 'Remove this connection?'}
      footer={(
        <div className="flex flex-col-reverse gap-2 md:flex-row md:justify-end">
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex min-h-11 cursor-pointer items-center justify-center rounded-full border border-mist-300 px-5 text-sm font-semibold text-navy-700 transition hover:bg-mist-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ocean-500"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full bg-red-700 px-5 text-sm font-bold text-white hover:bg-red-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ocean-500"
          >
            <UserMinus aria-hidden="true" className="size-4" />
            Remove connection
          </button>
        </div>
      )}
    >
      <p className="px-3 pb-2 text-sm leading-6 text-ink">
        You will no longer be connected.
      </p>
    </BottomSheet>
  )
}
