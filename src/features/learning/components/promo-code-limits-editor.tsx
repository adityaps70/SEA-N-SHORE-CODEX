'use client'

import { useRouter } from 'next/navigation'
import { useId, useState, useTransition } from 'react'
import { Loader2, Pencil } from 'lucide-react'
import type { PlainFieldErrors } from '@/lib/validation/plain-messages'
import { updatePromoCodeLimits } from '../promo-code-actions'
import { freePromoCodeWarning, type PromoCodeTerms } from '../promo-codes'

const fieldClass = (invalid: boolean) =>
  `mt-1.5 min-h-11 w-full rounded-xl border bg-white px-3.5 py-2.5 text-sm text-navy-950 outline-none focus:ring-2 ${
    invalid ? 'border-red-400 focus:ring-red-100' : 'border-mist-200 focus:border-teal-500 focus:ring-teal-100'
  }`

/** An ISO time -> its day in India, for a date input ("2026-12-31"). */
function istDay(value: string | null) {
  if (!value) return ''
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value))
}

function endOfDayIst(value: string) {
  return value ? new Date(`${value}T23:59:59+05:30`).toISOString() : null
}

function wholeNumber(value: string) {
  const trimmed = value.trim()
  if (!trimmed) return null
  return /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN
}

type Props = {
  codeId: string
  code: string
  terms: PromoCodeTerms
  usageLimit: number | null
  validUntil: string | null
}

/**
 * Studio › Promo codes (owner, 28 Dec): change a code's total uses and end date after it was made. Nothing else about
 * a code can change, so a buyer's price never changes under them.
 */
export function PromoCodeLimitsEditor({ codeId, code, terms, usageLimit, validUntil }: Props) {
  const router = useRouter()
  const id = useId()
  const [open, setOpen] = useState(false)
  const [limit, setLimit] = useState(usageLimit === null ? '' : String(usageLimit))
  const [until, setUntil] = useState(istDay(validUntil))
  const [errors, setErrors] = useState<PlainFieldErrors>({})
  const [message, setMessage] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const warning = freePromoCodeWarning({ terms, usageLimit: wholeNumber(limit), validUntil: until ? until : null })

  function save(endNow: boolean) {
    setMessage(null)
    setErrors({})
    const usage = wholeNumber(limit)
    startTransition(async () => {
      const result = await updatePromoCodeLimits({
        codeId,
        usageLimit: usage === null ? null : Number.isFinite(usage) ? usage : -1,
        // An end date left as it was keeps its exact time (a code ended earlier today stays ended).
        validUntil: endNow ? null : until === istDay(validUntil) ? validUntil : endOfDayIst(until),
        endNow,
      })
      if (!result.ok) {
        setErrors(result.fieldErrors ?? {})
        setMessage(result.error)
        return
      }
      setOpen(false)
      router.refresh()
    })
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`Edit limits for ${code}`}
        className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-mist-200 px-3 text-sm font-bold text-navy-950 hover:bg-mist-50"
      >
        <Pencil aria-hidden="true" className="size-4" /> Edit limits
      </button>
    )
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        save(false)
      }}
      noValidate
      aria-label={`Edit limits for ${code}`}
      className="w-full rounded-2xl border border-mist-200 bg-mist-50/60 p-4 sm:w-80"
    >
      <label htmlFor={`${id}-limit`} className="block text-sm font-semibold text-navy-950">
        Total uses <span className="font-normal text-muted">(empty = no limit)</span>
      </label>
      <input
        id={`${id}-limit`}
        className={fieldClass(Boolean(errors.usageLimit))}
        inputMode="numeric"
        value={limit}
        onChange={(event) => setLimit(event.target.value)}
        aria-invalid={Boolean(errors.usageLimit)}
      />
      {errors.usageLimit ? <span className="mt-1 block text-xs font-medium text-red-700">{errors.usageLimit[0]}</span> : null}
      <label htmlFor={`${id}-until`} className="mt-3 block text-sm font-semibold text-navy-950">
        Valid until <span className="font-normal text-muted">(empty = no end date)</span>
      </label>
      <input
        id={`${id}-until`}
        type="date"
        className={fieldClass(Boolean(errors.validUntil))}
        value={until}
        onChange={(event) => setUntil(event.target.value)}
        aria-invalid={Boolean(errors.validUntil)}
      />
      {errors.validUntil ? <span className="mt-1 block text-xs font-medium text-red-700">{errors.validUntil[0]}</span> : null}
      {warning ? <p role="note" className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs font-semibold text-amber-950">{warning}</p> : null}
      <p className="mt-3 text-xs text-muted">Changes apply to checkouts from now on. Uses already taken stay counted.</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="submit" disabled={pending} className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-navy-950 px-4 text-sm font-bold text-white hover:bg-navy-900 disabled:opacity-60">
          {pending ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : null}
          Save
        </button>
        <button type="button" disabled={pending} onClick={() => save(true)} className="inline-flex min-h-10 items-center rounded-xl border border-rose-200 px-3 text-sm font-bold text-rose-800 hover:bg-rose-50 disabled:opacity-60">
          End now
        </button>
        <button type="button" disabled={pending} onClick={() => setOpen(false)} className="inline-flex min-h-10 items-center px-2 text-sm font-bold text-navy-700 hover:underline">
          Cancel
        </button>
      </div>
      {message ? <p role="alert" className="mt-2 text-sm text-rose-700">{message}</p> : null}
    </form>
  )
}
