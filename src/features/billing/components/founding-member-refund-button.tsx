'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { requestFoundingMemberRefundAction } from '../founding-member-actions'

/** The buyer's own full refund within 7 days, with a confirm step (it ends the plan and the badge). */
export function FoundingMemberRefundButton({ orderId, refundUntilLabel }: { orderId: string; refundUntilLabel: string }) {
  const router = useRouter()
  const [confirming, setConfirming] = useState(false)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)
  const [pending, startTransition] = useTransition()

  if (message?.tone === 'ok') return <p role="status" className="text-sm font-semibold text-teal-800">{message.text}</p>

  return (
    <div className="space-y-2">
      {confirming ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-3">
          <p className="text-sm leading-6 text-red-950">Refund ₹50,000 in full? Your Founding Member plan and badge end when the refund is confirmed. This cannot be undone.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={pending}
              className="min-h-11 cursor-pointer rounded-xl bg-red-700 px-4 text-sm font-bold text-white hover:bg-red-800 disabled:opacity-60"
              onClick={() => startTransition(async () => {
                const result = await requestFoundingMemberRefundAction(orderId)
                setMessage(result.ok ? { tone: 'ok', text: result.message } : { tone: 'error', text: result.error })
                setConfirming(false)
                if (result.ok) router.refresh()
              })}
            >
              {pending ? 'Refunding…' : 'Yes, refund in full'}
            </button>
            <button type="button" disabled={pending} className="min-h-11 cursor-pointer rounded-xl border border-mist-200 bg-white px-4 text-sm font-bold text-navy-950 hover:bg-mist-50" onClick={() => setConfirming(false)}>
              Keep my plan
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="min-h-11 cursor-pointer rounded-xl border border-mist-200 bg-white px-4 text-sm font-bold text-navy-950 hover:bg-mist-50" onClick={() => setConfirming(true)}>
          Ask for a full refund (until {refundUntilLabel})
        </button>
      )}
      {message?.tone === 'error' ? <p role="alert" className="text-sm text-red-700">{message.text}</p> : null}
    </div>
  )
}
