'use client'

import { useRouter } from 'next/navigation'
import { useId, useState, useTransition } from 'react'
import { buttonClass } from '@/components/ui/interactive-styles'
import { createAdminTestPriceAction, switchOffAdminTestPriceAction } from '../admin-actions'

/**
 * Owner (2 Dec): create a "Test price (admins only)", charged every day (at least ₹10), for a supervised live test of
 * Plan coupons Part B. Members never see or get it; member prices are not touched.
 */
export function AdminTestPriceForm() {
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [plan, setPlan] = useState<'creator_pro' | 'organization_pro'>('creator_pro')
  const [amount, setAmount] = useState('10')
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const id = useId()

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setMessage(null)
    try {
      const result = await createAdminTestPriceAction({ plan, amount })
      setMessage(result.ok ? { ok: true, text: result.message } : { ok: false, text: result.error })
      if (result.ok) startTransition(() => router.refresh())
    } catch {
      setMessage({ ok: false, text: 'The test price could not be saved. Check your connection and try again.' })
    } finally {
      setPending(false)
    }
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-3 p-4 sm:flex-row sm:flex-wrap sm:items-end" noValidate aria-label="New test price (admins only)">
      <div className="space-y-1">
        <label htmlFor={`${id}-plan`} className="text-sm font-semibold text-navy-900">Plan</label>
        <select id={`${id}-plan`} value={plan} onChange={(event) => setPlan(event.target.value === 'organization_pro' ? 'organization_pro' : 'creator_pro')} className="min-h-11 w-full rounded-xl border border-mist-200 bg-white px-3 text-sm text-navy-950">
          <option value="creator_pro">Creator Pro</option>
          <option value="organization_pro">Organization Pro</option>
        </select>
      </div>
      <div className="space-y-1">
        <label htmlFor={`${id}-amount`} className="text-sm font-semibold text-navy-900">Price per day in rupees (at least ₹10)</label>
        <input id={`${id}-amount`} inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} className="min-h-11 w-full rounded-xl border border-mist-200 bg-white px-3 text-sm text-navy-950" />
      </div>
      <button type="submit" disabled={pending} aria-busy={pending || undefined} className={buttonClass({ variant: 'primary' })}>
        {pending ? 'Saving…' : 'Create test price (admins only)'}
      </button>
      <div aria-live="polite" className="sm:basis-full">
        {message ? <p className={`text-sm font-medium ${message.ok ? 'text-emerald-800' : 'text-rose-700'}`}>{message.text}</p> : null}
      </div>
    </form>
  )
}

/** Owner (2 Dec): switch an admin-only test price off. Test mandates already set up keep their price row. */
export function AdminTestPriceSwitchOff({ priceId, label }: { priceId: string; label: string }) {
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function switchOff() {
    setPending(true)
    setError(null)
    try {
      const result = await switchOffAdminTestPriceAction({ priceId })
      if (result.ok) startTransition(() => router.refresh())
      else setError(result.error)
    } catch {
      setError('The test price could not be switched off. Check your connection and try again.')
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="space-y-1">
      <button type="button" onClick={() => { void switchOff() }} disabled={pending} aria-busy={pending || undefined} className={buttonClass({ variant: 'secondary' })} aria-label={`Switch off ${label}`}>
        {pending ? 'Saving…' : 'Switch off'}
      </button>
      {error ? <p className="text-xs font-medium text-rose-700" role="alert">{error}</p> : null}
    </div>
  )
}
