'use client'

import { useId, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { finishFoundingMemberOrderAction, refundFoundingMemberOrderAction, saveFoundingMemberSettingsAction, type FoundingAdminResult } from '../founding-member-admin-actions'

const BUTTON = 'min-h-11 cursor-pointer rounded-xl px-4 text-sm font-bold disabled:cursor-not-allowed disabled:opacity-60'
const FIELD = 'mt-1.5 min-h-11 w-full rounded-xl border border-mist-200 bg-white px-3 text-sm text-navy-950 outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-100'

function Feedback({ result }: { result: FoundingAdminResult | null }) {
  if (!result) return null
  return result.ok
    ? <p role="status" className="text-sm font-semibold text-teal-800">{result.message}</p>
    : <p role="alert" className="text-sm text-red-700">{result.error}</p>
}

/** India time (UTC+05:30) for the end-date field, which the admin types as a local date and time. */
function toIstInput(iso: string | null) {
  if (!iso) return ''
  const ist = new Date(new Date(iso).getTime() + 330 * 60_000)
  return ist.toISOString().slice(0, 16)
}

function fromIstInput(value: string) {
  return value ? `${value}:00+05:30` : null
}

/** The switch, the end date (India time) and the number of places. */
export function FoundingMemberSettingsForm({ initial }: { initial: { enabled: boolean; seatLimit: number; endsAt: string | null } }) {
  const router = useRouter()
  const id = useId()
  const [enabled, setEnabled] = useState(initial.enabled)
  const [seatLimit, setSeatLimit] = useState(String(initial.seatLimit))
  const [endsAt, setEndsAt] = useState(toIstInput(initial.endsAt))
  const [result, setResult] = useState<FoundingAdminResult | null>(null)
  const [pending, startTransition] = useTransition()

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        startTransition(async () => {
          const saved = await saveFoundingMemberSettingsAction({ enabled, seatLimit: Number(seatLimit), endsAt: fromIstInput(endsAt) })
          setResult(saved)
          if (saved.ok) router.refresh()
        })
      }}
    >
      <label className="flex cursor-pointer items-start gap-3 text-sm font-semibold text-navy-950">
        <input type="checkbox" className="mt-1 size-4 accent-navy-950" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
        <span>
          On sale on the website
          <span className="block font-normal text-muted">Off: the card is hidden on Pricing and Plan & billing, and checkout is refused. Buyers keep their plan either way.</span>
        </span>
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-semibold text-navy-950" htmlFor={`${id}-limit`}>
          Places
          <input id={`${id}-limit`} type="number" min={1} step={1} inputMode="numeric" className={FIELD} value={seatLimit} onChange={(event) => setSeatLimit(event.target.value)} />
        </label>
        <label className="block text-sm font-semibold text-navy-950" htmlFor={`${id}-ends`}>
          Sale ends (India time)
          <input id={`${id}-ends`} type="datetime-local" className={FIELD} value={endsAt} onChange={(event) => setEndsAt(event.target.value)} />
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={`${BUTTON} bg-navy-950 text-white hover:bg-navy-900`}>{pending ? 'Saving…' : 'Save'}</button>
        <Feedback result={result} />
      </div>
    </form>
  )
}

/** Refund a kept order in full (any time, with a reason), with a confirm step. */
export function FoundingMemberAdminRefund({ orderId }: { orderId: string }) {
  const router = useRouter()
  const id = useId()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [result, setResult] = useState<FoundingAdminResult | null>(null)
  const [pending, startTransition] = useTransition()

  if (result?.ok) return <Feedback result={result} />
  if (!open) {
    return <button type="button" className={`${BUTTON} border border-mist-200 bg-white text-navy-950 hover:bg-mist-50`} onClick={() => setOpen(true)}>Refund…</button>
  }
  return (
    <div className="space-y-2 rounded-xl border border-red-200 bg-red-50 p-3">
      <label className="block text-sm font-semibold text-red-950" htmlFor={`${id}-reason`}>
        Reason (kept in the audit log)
        <input id={`${id}-reason`} className={FIELD} value={reason} maxLength={300} onChange={(event) => setReason(event.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending}
          className={`${BUTTON} bg-red-700 text-white hover:bg-red-800`}
          onClick={() => startTransition(async () => {
            const done = await refundFoundingMemberOrderAction({ orderId, reason })
            setResult(done)
            if (done.ok) router.refresh()
          })}
        >
          {pending ? 'Refunding…' : 'Refund ₹50,000 in full'}
        </button>
        <button type="button" disabled={pending} className={`${BUTTON} border border-mist-200 bg-white text-navy-950 hover:bg-mist-50`} onClick={() => setOpen(false)}>Cancel</button>
      </div>
      <Feedback result={result} />
    </div>
  )
}

/** Try again to stop the buyer's monthly or yearly auto-pay and start the lifetime plan. */
export function FoundingMemberAdminFinish({ orderId }: { orderId: string }) {
  const router = useRouter()
  const [result, setResult] = useState<FoundingAdminResult | null>(null)
  const [pending, startTransition] = useTransition()
  if (result?.ok) return <Feedback result={result} />
  return (
    <div className="space-y-1">
      <button
        type="button"
        disabled={pending}
        className={`${BUTTON} bg-navy-950 text-white hover:bg-navy-900`}
        onClick={() => startTransition(async () => {
          const done = await finishFoundingMemberOrderAction({ orderId })
          setResult(done)
          if (done.ok) router.refresh()
        })}
      >
        {pending ? 'Finishing…' : 'Finish'}
      </button>
      <Feedback result={result} />
    </div>
  )
}
