'use client'

import { useRouter } from 'next/navigation'
import { useId, useState, useTransition } from 'react'
import { createPlanCouponAction, setPartialDiscountCouponsAction, setPlanCouponDisabledAction } from '../plan-coupon-actions'
import { ALL_BILLING_INTERVALS, BILLING_INTERVALS, INTERVAL_LABELS, TEST_BILLING_INTERVAL, PAID_PLAN_CODES, PLAN_LABELS, type BillingInterval, type PaidPlanCode } from '../plans'
import { MAX_COUPON_PERIODS, MAX_FREE_MONTHS } from '../plan-coupons'
import { buttonClass } from '@/components/ui/interactive-styles'

const inputClass = 'min-h-11 w-full rounded-xl border border-mist-200 bg-white px-3 text-sm text-navy-950 outline-none focus:border-teal-500 aria-[invalid=true]:border-rose-400'
const labelClass = 'text-sm font-semibold text-navy-900'

/** A date input (YYYY-MM-DD) as the start (00:00) or end (23:59:59) of that day in India. */
function istDate(value: string, end: boolean) {
  if (!value) return null
  return `${value}T${end ? '23:59:59' : '00:00:00'}+05:30`
}

function intOrNull(value: string) {
  const trimmed = value.trim()
  if (!trimmed) return null
  const number = Number(trimmed)
  return Number.isFinite(number) ? number : NaN
}

/** Admin › Billing › Coupons: a new code (owner, 30 Nov). */
export function PlanCouponForm() {
  const router = useRouter()
  const id = useId()
  const [, startTransition] = useTransition()
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [code, setCode] = useState('')
  const [note, setNote] = useState('')
  const [plans, setPlans] = useState<PaidPlanCode[]>([...PAID_PLAN_CODES])
  const [intervals, setIntervals] = useState<BillingInterval[]>([...BILLING_INTERVALS])
  const [kind, setKind] = useState<'free_months' | 'percent'>('free_months')
  const [freeMonths, setFreeMonths] = useState('1')
  const [percentOff, setPercentOff] = useState('100')
  const [periods, setPeriods] = useState('1')
  const [newOnly, setNewOnly] = useState(false)
  const [usageLimit, setUsageLimit] = useState('')
  const [perSubjectLimit, setPerSubjectLimit] = useState('1')
  const [validFrom, setValidFrom] = useState('')
  const [validUntil, setValidUntil] = useState('')

  function toggle<T>(list: T[], value: T) {
    return list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value]
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setMessage(null)
    setErrors({})
    try {
      const result = await createPlanCouponAction({
        code,
        note: note || null,
        planCodes: plans,
        intervals,
        discountKind: kind,
        // 100% off is free time (Part A); 1–99% off is a discounted price for that many payments (Part B).
        percentOff: kind === 'percent' ? intOrNull(percentOff) : null,
        freeMonths: kind === 'free_months' ? intOrNull(freeMonths) : null,
        periods: kind === 'percent' ? intOrNull(periods) ?? 1 : 1,
        newSubscribersOnly: newOnly,
        usageLimit: intOrNull(usageLimit),
        perSubjectLimit: intOrNull(perSubjectLimit),
        validFrom: istDate(validFrom, false),
        validUntil: istDate(validUntil, true),
      })
      if (result.ok) {
        setMessage({ ok: true, text: result.message })
        setCode('')
        setNote('')
        startTransition(() => router.refresh())
      } else {
        setErrors(result.fieldErrors ?? {})
        setMessage({ ok: false, text: result.error })
      }
    } catch {
      setMessage({ ok: false, text: 'We couldn’t reach Sea N Shore. Check your connection and try again.' })
    } finally {
      setPending(false)
    }
  }

  const fieldError = (name: string) => errors[name] ? <p className="text-xs font-medium text-rose-700">{errors[name]}</p> : null

  return (
    <form onSubmit={submit} className="grid gap-4 p-4 sm:grid-cols-2" noValidate aria-label="New coupon">
      <div className="space-y-1">
        <label htmlFor={`${id}-code`} className={labelClass}>Code</label>
        <input id={`${id}-code`} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="WELCOME3" className={inputClass} aria-invalid={errors.code ? true : undefined} autoComplete="off" />
        {fieldError('code')}
      </div>
      <div className="space-y-1">
        <label htmlFor={`${id}-note`} className={labelClass}>Note (only admins see it)</label>
        <input id={`${id}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} className={inputClass} />
        {fieldError('note')}
      </div>

      <fieldset className="space-y-1">
        <legend className={labelClass}>Plans</legend>
        {PAID_PLAN_CODES.map((plan) => (
          <label key={plan} className="flex items-center gap-2 text-sm text-navy-900">
            <input type="checkbox" checked={plans.includes(plan)} onChange={() => setPlans(toggle(plans, plan))} /> {PLAN_LABELS[plan]}
          </label>
        ))}
        {fieldError('planCodes')}
      </fieldset>
      <fieldset className="space-y-1">
        <legend className={labelClass}>Payment intervals</legend>
        {ALL_BILLING_INTERVALS.map((interval) => (
          <label key={interval} className="flex items-center gap-2 text-sm text-navy-900">
            <input type="checkbox" checked={intervals.includes(interval)} onChange={() => setIntervals(toggle(intervals, interval))} />{' '}
            {interval === TEST_BILLING_INTERVAL ? 'Daily (test prices, admins only)' : INTERVAL_LABELS[interval].adjective}
          </label>
        ))}
        {fieldError('intervals')}
      </fieldset>

      <fieldset className="space-y-2 sm:col-span-2">
        <legend className={labelClass}>Discount</legend>
        <label className="flex items-center gap-2 text-sm text-navy-900">
          <input type="radio" name={`${id}-kind`} checked={kind === 'free_months'} onChange={() => setKind('free_months')} /> Free extra months
        </label>
        {kind === 'free_months' ? (
          <div className="ml-6 max-w-48 space-y-1">
            <label htmlFor={`${id}-months`} className="text-xs font-semibold text-navy-800">Months free (1–{MAX_FREE_MONTHS})</label>
            <input id={`${id}-months`} inputMode="numeric" value={freeMonths} onChange={(e) => setFreeMonths(e.target.value)} className={inputClass} aria-invalid={errors.freeMonths ? true : undefined} />
            {fieldError('freeMonths')}
          </div>
        ) : null}
        <label className="flex items-center gap-2 text-sm text-navy-900">
          <input type="radio" name={`${id}-kind`} checked={kind === 'percent'} onChange={() => setKind('percent')} /> A percentage off for a number of payments
        </label>
        {kind === 'percent' ? (
          <div className="ml-6 grid max-w-md gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor={`${id}-percent`} className="text-xs font-semibold text-navy-800">Percentage off (1–100; 100 = free)</label>
              <input id={`${id}-percent`} inputMode="numeric" value={percentOff} onChange={(e) => setPercentOff(e.target.value)} className={inputClass} aria-invalid={errors.percentOff ? true : undefined} />
              {fieldError('percentOff')}
            </div>
            <div className="space-y-1">
              <label htmlFor={`${id}-periods`} className="text-xs font-semibold text-navy-800">Number of payments (1–{MAX_COUPON_PERIODS})</label>
              <input id={`${id}-periods`} inputMode="numeric" value={periods} onChange={(e) => setPeriods(e.target.value)} className={inputClass} aria-invalid={errors.periods ? true : undefined} />
              {fieldError('periods')}
            </div>
          </div>
        ) : null}
        <p className="text-xs leading-5 text-muted">
          100% off gives free time before the first payment. 1–99% off charges the discounted price (rounded down to whole rupees, never below ₹1) for that many payments, then the full price; Sea N Shore raises those payments itself and emails the member before each one. After a free trial the coupon covers the first paid periods after the trial.
        </p>
      </fieldset>

      <div className="space-y-1">
        <label htmlFor={`${id}-usage`} className={labelClass}>Total uses allowed (empty = no limit)</label>
        <input id={`${id}-usage`} inputMode="numeric" value={usageLimit} onChange={(e) => setUsageLimit(e.target.value)} className={inputClass} aria-invalid={errors.usageLimit ? true : undefined} />
        {fieldError('usageLimit')}
      </div>
      <div className="space-y-1">
        <label htmlFor={`${id}-per`} className={labelClass}>Uses per member or organization (empty = no limit)</label>
        <input id={`${id}-per`} inputMode="numeric" value={perSubjectLimit} onChange={(e) => setPerSubjectLimit(e.target.value)} className={inputClass} aria-invalid={errors.perSubjectLimit ? true : undefined} />
        {fieldError('perSubjectLimit')}
      </div>
      <div className="space-y-1">
        <label htmlFor={`${id}-from`} className={labelClass}>Starts (empty = now)</label>
        <input id={`${id}-from`} type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} className={inputClass} />
        {fieldError('validFrom')}
      </div>
      <div className="space-y-1">
        <label htmlFor={`${id}-until`} className={labelClass}>Ends (empty = no end)</label>
        <input id={`${id}-until`} type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} className={inputClass} aria-invalid={errors.validUntil ? true : undefined} />
        {fieldError('validUntil')}
      </div>
      <label className="flex items-center gap-2 text-sm text-navy-900 sm:col-span-2">
        <input type="checkbox" checked={newOnly} onChange={(e) => setNewOnly(e.target.checked)} /> New subscribers only (never had this plan on auto-pay)
      </label>

      <div className="space-y-2 sm:col-span-2">
        <button type="submit" disabled={pending} aria-busy={pending || undefined} className={buttonClass({ variant: 'primary' })}>
          {pending ? 'Saving…' : 'Create coupon'}
        </button>
        <div aria-live="polite">
          {message ? <p className={`text-sm font-medium ${message.ok ? 'text-emerald-800' : 'text-rose-700'}`}>{message.text}</p> : null}
        </div>
      </div>
    </form>
  )
}

/** Turns a coupon off (no new uses) or back on. */
export function PlanCouponToggle({ id, code, disabled }: { id: string; code: string; disabled: boolean }) {
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function toggle() {
    setPending(true)
    setError(null)
    try {
      const result = await setPlanCouponDisabledAction({ id, disabled: !disabled })
      if (result.ok) startTransition(() => router.refresh())
      else setError(result.error)
    } catch {
      setError('We couldn’t reach Sea N Shore. Try again.')
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="space-y-1">
      <button type="button" onClick={() => { void toggle() }} disabled={pending} aria-busy={pending || undefined} className={buttonClass({ variant: 'secondary' })} aria-label={`${disabled ? 'Turn on' : 'Turn off'} ${code}`}>
        {pending ? 'Saving…' : disabled ? 'Turn on' : 'Turn off'}
      </button>
      {error ? <p className="text-xs font-medium text-rose-700" role="alert">{error}</p> : null}
    </div>
  )
}

/**
 * Owner (2 Dec): "Partial-discount coupons for members", off by default. While off, a 1–99% coupon works only on an
 * admin-only test price (for the supervised live test); members are told the code can't be used yet.
 */
export function PartialDiscountCouponsSwitch({ enabled }: { enabled: boolean }) {
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  async function toggle() {
    setPending(true)
    setMessage(null)
    try {
      const result = await setPartialDiscountCouponsAction({ enabled: !enabled })
      setMessage(result.ok ? { ok: true, text: result.message } : { ok: false, text: result.error })
      if (result.ok) startTransition(() => router.refresh())
    } catch {
      setMessage({ ok: false, text: 'We couldn’t reach Sea N Shore. Try again.' })
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="space-y-2" data-testid="partial-discount-switch">
      <p className="text-sm text-navy-900">
        Partial-discount coupons for members: <span className="font-semibold">{enabled ? 'On' : 'Off'}</span>
      </p>
      <button type="button" onClick={() => { void toggle() }} disabled={pending} aria-busy={pending || undefined} className={buttonClass({ variant: enabled ? 'secondary' : 'primary' })}>
        {pending ? 'Saving…' : enabled ? 'Turn off for members' : 'Turn on for members'}
      </button>
      <div aria-live="polite">
        {message ? <p className={`text-sm font-medium ${message.ok ? 'text-emerald-800' : 'text-rose-700'}`}>{message.text}</p> : null}
      </div>
    </div>
  )
}
