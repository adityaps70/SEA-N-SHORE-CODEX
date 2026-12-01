'use client'

import { useActionState, useEffect, useId, useRef, type ReactNode } from 'react'
import { FormErrorSummary, focusFirstFormError } from '@/components/ui/form-error-summary'
import { supportInputClass, supportPrimaryButtonClass } from '@/features/support/components/form-styles'
import { saveSignupProtectionAction, type SiteSettingsFormState } from '../admin-actions'
import type { SignupProtectionFormValues } from '../signup-protection-form-values'

const LABELS: Record<keyof SignupProtectionFormValues, string> = {
  blockedEmailDomains: 'Blocked email domains',
  reservedWords: 'Reserved words',
  spikeThresholdPerHour: 'Sign-up spike alert (accounts an hour)',
  linkedWindowHours: 'Linked accounts window (hours)',
}

const HINTS: Record<keyof SignupProtectionFormValues, string> = {
  blockedEmailDomains: 'One domain per line, like mailinator.com. Subdomains are blocked too.',
  reservedWords: 'One word or phrase per line. Names and usernames containing it as whole words are refused.',
  spikeThresholdPerHour: 'The owner is emailed once when more accounts than this are created in an hour.',
  linkedWindowHours: 'Accounts first signed in from the same network within this many hours are listed together.',
}

/**
 * Sign-up protection (owner, 1 Dec): Admin › Site settings › Sign-up protection. Nothing here bans anyone; the lists
 * refuse new sign-ups and name changes, and the numbers drive the spike email and the linked accounts list.
 */
export function SignupProtectionForm({ initial }: { initial: SignupProtectionFormValues }) {
  const [state, formAction, pending] = useActionState<SiteSettingsFormState<SignupProtectionFormValues>, FormData>(saveSignupProtectionAction, { status: 'idle' })
  const id = useId()
  const formRef = useRef<HTMLFormElement | null>(null)
  const values = state.values ?? initial
  const errors = state.fieldErrors ?? {}

  useEffect(() => {
    if (state.status === 'error') focusFirstFormError(formRef.current)
  }, [state])

  function field(name: keyof SignupProtectionFormValues, control: (props: {
    id: string
    name: string
    defaultValue: string
    'aria-invalid': boolean
    'aria-describedby': string
  }) => ReactNode) {
    const errorId = `${id}-${name}-error`
    const hintId = `${id}-${name}-hint`
    return (
      <div className="grid gap-1.5">
        <label htmlFor={`${id}-${name}`} className="text-sm font-medium text-navy-900">{LABELS[name]}</label>
        <div key={`${name}-${state.status}-${values[name]}`}>
          {control({
            id: `${id}-${name}`,
            name,
            defaultValue: values[name],
            'aria-invalid': Boolean(errors[name]),
            'aria-describedby': errors[name] ? `${errorId} ${hintId}` : hintId,
          })}
        </div>
        <p id={hintId} className="text-xs text-muted">{HINTS[name]}</p>
        {errors[name] ? <p id={errorId} className="text-sm text-red-700">{errors[name]}</p> : null}
      </div>
    )
  }

  return (
    <form ref={formRef} action={formAction} noValidate className="grid gap-4">
      {state.status === 'error' ? (
        <FormErrorSummary
          error={Object.keys(errors).length ? null : state.message}
          fieldErrors={Object.fromEntries(Object.entries(errors).map(([key, message]) => [key, [message]]))}
          fieldLabels={LABELS}
        />
      ) : null}
      <p className="rounded-xl border border-ocean-200 bg-ocean-50 p-3 text-sm text-ocean-900">
        Apple’s privaterelay.appleid.com (Sign in with Apple) is never blocked, even if it is listed. Reserved words match
        whole words only: “Testa” and “Adminson” are allowed, “QA Team” is not.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        {field('blockedEmailDomains', (props) => (
          <textarea {...props} rows={10} autoCapitalize="none" autoComplete="off" spellCheck={false} className={`${supportInputClass} py-2.5 font-mono`} />
        ))}
        {field('reservedWords', (props) => (
          <textarea {...props} rows={10} autoCapitalize="none" autoComplete="off" spellCheck={false} className={`${supportInputClass} py-2.5 font-mono`} />
        ))}
        {field('spikeThresholdPerHour', (props) => (
          <input {...props} type="number" inputMode="numeric" min={5} max={100000} step={1} className={supportInputClass} />
        ))}
        {field('linkedWindowHours', (props) => (
          <input {...props} type="number" inputMode="numeric" min={1} max={168} step={1} className={supportInputClass} />
        ))}
      </div>
      <p role="status" aria-live="polite" className={state.status === 'success' ? 'text-sm font-semibold text-emerald-800' : 'sr-only'}>
        {state.status === 'success' ? state.message : ''}
      </p>
      <div>
        <button type="submit" disabled={pending} className={`${supportPrimaryButtonClass} max-md:w-full`}>
          {pending ? 'Saving…' : 'Save sign-up protection'}
        </button>
      </div>
    </form>
  )
}
