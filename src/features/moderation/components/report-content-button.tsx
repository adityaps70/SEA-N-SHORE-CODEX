'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'
import { Flag, ShieldAlert, X } from 'lucide-react'
import { iconButtonClass, primaryButtonClass, reportButtonClass, secondaryButtonClass } from '@/components/ui/interactive-styles'
import { reportContent } from '../actions'
import {
  MODERATION_TARGET_LABELS,
  REPORT_REASON_LABELS,
  allowedReportReasons,
  type ModerationReportReason,
  type ModerationTargetType,
} from '../types'

/** What the reporter sees after a report is saved. A reported post also leaves their feed (moderation repository). */
export function reportSubmittedStatus(targetType: ModerationTargetType) {
  if (targetType === 'post') return 'Report submitted for review. We’ve hidden this post from your feed.'
  if (targetType === 'message') return 'Report submitted for review. We’ve hidden this message from you.'
  return 'Report submitted for review.'
}

export function ReportContentButton({
  targetType,
  targetId,
  label = 'Report',
  iconOnly = false,
  className = '',
  defaultOpen = false,
  hideTrigger = false,
  onClose,
  onReported,
}: {
  targetType: ModerationTargetType
  targetId: string
  label?: string
  iconOnly?: boolean
  className?: string
  /** Open the report form on mount, e.g. when launched from an overflow menu item. */
  defaultOpen?: boolean
  /** Render only the report form, without its own trigger button. */
  hideTrigger?: boolean
  onClose?(): void
  /** Called once the report is saved, e.g. to hide the reported message from the reporter straight away. */
  onReported?(): void
}) {
  const reasons = useMemo(() => allowedReportReasons(targetType), [targetType])
  const [open, setOpen] = useState(defaultOpen)
  const [reason, setReason] = useState<ModerationReportReason>(reasons[0] ?? 'other')
  const [details, setDetails] = useState('')
  const [status, setStatus] = useState('')
  const [pending, startTransition] = useTransition()

  function close() {
    if (pending) return
    setOpen(false)
    setStatus('')
    onClose?.()
  }

  useEffect(() => {
    if (!open) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') close()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  })

  return (
    <>
      {hideTrigger ? null : <button
        type="button"
        aria-label={iconOnly ? label : undefined}
        onClick={() => {
          setReason(reasons[0] ?? 'other')
          setDetails('')
          setStatus('')
          setOpen(true)
        }}
        className={className || (iconOnly
          ? 'inline-flex min-h-10 min-w-10 cursor-pointer items-center justify-center rounded-xl px-2 text-muted transition hover:bg-mist-100 hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ocean-500'
          : reportButtonClass)}
      >
        <Flag aria-hidden="true" className="size-4" />
        {iconOnly ? null : label}
      </button>}

      {open ? (
        <div className="fixed inset-0 z-[150] grid place-items-center bg-navy-950/45 p-4 backdrop-blur-[2px]">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Report ${MODERATION_TARGET_LABELS[targetType] ?? targetType}`}
            className="w-full max-w-md rounded-[1.5rem] border border-mist-100 bg-white p-5 shadow-2xl sm:p-6"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em] text-red-700">
                  <ShieldAlert aria-hidden="true" className="size-4" />
                  Safety report
                </p>
                <h2 className="mt-1 text-xl font-bold text-navy-950">Report this {MODERATION_TARGET_LABELS[targetType] ?? targetType}</h2>
                <p className="mt-1 text-sm leading-6 text-muted">
                  Reports are reviewed by Sea N Shore administrators. Reporting does not automatically remove content.
                </p>
              </div>
              <button type="button" aria-label="Close report form" onClick={close} className={iconButtonClass}>
                <X aria-hidden="true" className="size-4" />
              </button>
            </div>

            <label className="mt-5 block text-sm font-semibold text-navy-950">
              Reason
              <select
                aria-label="Reason"
                value={reason}
                onChange={(event) => setReason(event.target.value as ModerationReportReason)}
                className="mt-1.5 min-h-11 w-full rounded-xl border border-mist-100 bg-white px-3 text-sm text-ink outline-none focus:border-ocean-500"
              >
                {reasons.map((value) => (
                  <option key={value} value={value}>{REPORT_REASON_LABELS[value]}</option>
                ))}
              </select>
            </label>

            {reason === 'copyright_infringement' ? (
              <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-xs leading-5 text-amber-950">
                <p className="font-bold">Copyright/IP complaint</p>
                <p className="mt-1">
                  Identify the copyrighted work, explain where it appears here, and state that you are the rights holder or authorised to act for the rights holder. Include an original/source reference where available.
                </p>
              </div>
            ) : null}

            <label className="mt-4 block text-sm font-semibold text-navy-950">
              Additional details
              <textarea
                aria-label="Additional details"
                value={details}
                onChange={(event) => setDetails(event.target.value)}
                maxLength={4000}
                rows={4}
                className="mt-1.5 w-full resize-y rounded-xl border border-mist-100 bg-white px-3 py-2 text-sm text-ink outline-none placeholder:text-muted focus:border-ocean-500"
                placeholder={reason === 'copyright_infringement'
                  ? 'Identify the original work, your rights/authority, and the material you believe infringes it.'
                  : 'Add useful context for the moderation team.'}
              />
            </label>

            {status ? (
              <p role="status" className={`mt-3 text-sm font-semibold ${status.startsWith('Report submitted') ? 'text-emerald-700' : 'text-red-700'}`}>
                {status}
              </p>
            ) : null}

            <div className="mt-5 flex justify-end gap-2">
              <button type="button" disabled={pending} onClick={close} className={secondaryButtonClass}>
                Cancel
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  setStatus('')
                  startTransition(async () => {
                    const result = await reportContent({ targetType, targetId, reason, details })
                    if (result.ok) {
                      setStatus(reportSubmittedStatus(targetType))
                      setDetails('')
                      onReported?.()
                    } else {
                      setStatus(result.error)
                    }
                  })
                }}
                className={primaryButtonClass}
              >
                {pending ? 'Submitting…' : 'Submit report'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  )
}
