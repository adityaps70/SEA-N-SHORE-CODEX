'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useId, useState, useTransition } from 'react'
import { buttonClass } from '@/components/ui/interactive-styles'
import { addEarlyAccessAction, removeEarlyAccessAction, setPlanTrialSwitchAction, setTestTrialDaysAction, type PlanTrialAdminResult } from '../trial-admin-actions'

/**
 * Auto-pay free trials (owner, 10 Dec): the controls of Admin › Billing › "Free trials from 1 Jan 2027". Each one calls
 * a server action in trial-admin-actions.ts (platform administrator, admin MFA, saved and audited), shows its answer and
 * refreshes the page.
 */

const inputClass = 'min-h-11 w-full rounded-xl border border-mist-200 bg-white px-3 text-sm text-navy-950 outline-none focus:border-teal-500 aria-[invalid=true]:border-rose-400'
const UNREACHABLE = 'We couldn’t reach Sea N Shore. Try again.'

type Message = { ok: boolean; text: string } | null

function useAdminAction() {
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [pending, setPending] = useState(false)
  const [message, setMessage] = useState<Message>(null)
  async function run(action: () => Promise<PlanTrialAdminResult>) {
    setPending(true)
    setMessage(null)
    try {
      const result = await action()
      setMessage(result.ok ? { ok: true, text: result.message } : { ok: false, text: result.error })
      if (result.ok) startTransition(() => router.refresh())
      return result.ok
    } catch {
      setMessage({ ok: false, text: UNREACHABLE })
      return false
    } finally {
      setPending(false)
    }
  }
  return { pending, message, run }
}

function Answer({ message }: { message: Message }) {
  return (
    <div aria-live="polite">
      {message ? <p className={`text-sm font-medium ${message.ok ? 'text-emerald-800' : 'text-rose-700'}`}>{message.text}</p> : null}
    </div>
  )
}

/** One on/off setting of plan_trials_2027 (off by default). */
export function PlanTrialSwitch({ setting, enabled, label, explanation }: {
  setting: 'trialsOutsideIndia' | 'refundWindow48h' | 'merchantChargedTrials'
  enabled: boolean
  label: string
  explanation: string
}) {
  const { pending, message, run } = useAdminAction()
  const explanationId = useId()
  return (
    <div className="space-y-2" data-testid={`plan-trial-switch-${setting}`}>
      <p className="text-sm text-navy-900">
        {label}: <span className="font-semibold">{enabled ? 'On' : 'Off'}</span>
      </p>
      <p id={explanationId} className="text-sm text-muted">{explanation}</p>
      <button
        type="button"
        onClick={() => { void run(() => setPlanTrialSwitchAction({ setting, enabled: !enabled })) }}
        disabled={pending}
        aria-busy={pending || undefined}
        aria-describedby={explanationId}
        aria-label={`${enabled ? 'Turn off' : 'Turn on'}: ${label}`}
        className={buttonClass({ variant: enabled ? 'secondary' : 'primary' })}
      >
        {pending ? 'Saving…' : enabled ? 'Turn off' : 'Turn on'}
      </button>
      <Answer message={message} />
    </div>
  )
}

export type EarlyAccessListEntry = { kind: 'profile' | 'company'; id: string; name: string | null; href: string | null }

function AddEarlyAccess({ kind }: { kind: 'profile' | 'company' }) {
  const { pending, message, run } = useAdminAction()
  const [value, setValue] = useState('')
  const inputId = useId()
  const noun = kind === 'profile' ? 'member' : 'organization'
  return (
    <form
      className="space-y-2"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void run(() => addEarlyAccessAction({ kind, account: value })).then((ok) => { if (ok) setValue('') })
      }}
    >
      <label htmlFor={inputId} className="text-sm font-semibold text-navy-900">Add a{kind === 'profile' ? ' member' : 'n organization'}</label>
      <p className="text-xs text-muted">
        Paste the {noun}’s id, or the link to their page in Admin › {kind === 'profile' ? 'Users' : 'Organizations'}. Their name is shown once added.
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          id={inputId}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          placeholder="3f2a…-…"
          aria-invalid={message && !message.ok ? true : undefined}
          className={inputClass}
        />
        <button type="submit" disabled={pending || !value.trim()} aria-busy={pending || undefined} className={buttonClass({ variant: 'primary' })}>
          {pending ? 'Adding…' : 'Add'}
        </button>
      </div>
      <Answer message={message} />
    </form>
  )
}

function RemoveEarlyAccess({ entry }: { entry: EarlyAccessListEntry }) {
  const { pending, message, run } = useAdminAction()
  const label = entry.name ?? 'this account'
  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={() => { void run(() => removeEarlyAccessAction({ kind: entry.kind, id: entry.id })) }}
        disabled={pending}
        aria-busy={pending || undefined}
        aria-label={`Remove ${label} from early access`}
        className={buttonClass({ variant: 'secondary', size: 'sm' })}
      >
        {pending ? 'Removing…' : 'Remove'}
      </button>
      {message && !message.ok ? <p className="text-xs font-medium text-rose-700" role="alert">{message.text}</p> : null}
    </div>
  )
}

/**
 * Early access (before 1 Jan 2027 only): the members and organizations offered the auto-pay trial now, with their
 * names, and the forms to add or remove one. After the switch moment the list is shown read-only (removal still works).
 */
export function EarlyAccessManager({ entries, open }: { entries: EarlyAccessListEntry[]; open: boolean }) {
  return (
    <div className="space-y-4" data-testid="early-access">
      {entries.length ? (
        <ul className="divide-y divide-mist-100 rounded-xl border border-mist-100" aria-label="Early access">
          {entries.map((entry) => (
            <li key={`${entry.kind}-${entry.id}`} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 text-sm">
                <p className="font-semibold text-navy-950">
                  {entry.href && entry.name ? <Link href={entry.href} className="text-ocean-700 hover:underline">{entry.name}</Link> : entry.name ?? 'Account not found'}
                  <span className="font-normal text-muted"> · {entry.kind === 'profile' ? 'Member' : 'Organization'}</span>
                </p>
                <p className="break-all font-mono text-xs text-muted">{entry.id}</p>
              </div>
              <RemoveEarlyAccess entry={entry} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">Nobody has early access.</p>
      )}
      {open ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <AddEarlyAccess kind="profile" />
          <AddEarlyAccess kind="company" />
        </div>
      ) : null}
    </div>
  )
}

/** Test trial length in days for early-access accounts (empty: 1 month). */
export function TestTrialDaysForm({ days, min, max }: { days: number | null; min: number; max: number }) {
  const { pending, message, run } = useAdminAction()
  const [value, setValue] = useState(days === null ? '' : String(days))
  const inputId = useId()
  const hintId = useId()
  return (
    <form
      className="space-y-2"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void run(() => setTestTrialDaysAction({ days: value }))
      }}
    >
      <label htmlFor={inputId} className="text-sm font-semibold text-navy-900">Test trial length (days)</label>
      <p id={hintId} className="text-xs text-muted">
        Leave empty for 1 month, or enter {min}–{max} days. Applies only to early-access accounts before 1 Jan 2027.
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          id={inputId}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          inputMode="numeric"
          autoComplete="off"
          aria-describedby={hintId}
          aria-invalid={message && !message.ok ? true : undefined}
          className={`${inputClass} sm:w-32`}
        />
        <button type="submit" disabled={pending} aria-busy={pending || undefined} className={buttonClass({ variant: 'primary' })}>
          {pending ? 'Saving…' : 'Save length'}
        </button>
      </div>
      <Answer message={message} />
    </form>
  )
}
