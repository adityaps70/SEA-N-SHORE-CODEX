'use client'

import { useActionState } from 'react'
import { supportPrimaryButtonClass } from '@/features/support/components/form-styles'
import { saveOpportunitiesModeAction, type SiteSettingsFormState } from '../admin-actions'
import { OPPORTUNITIES_MODES, type OpportunitiesMode, type OpportunitiesSetting } from '../schemas'

const MODES: Record<OpportunitiesMode, { label: string; text: string }> = {
  off: { label: 'Off', text: 'Nobody can open the section.' },
  admins: { label: 'Administrators only', text: 'For testing: platform administrators see it, everyone else sees nothing.' },
  on: { label: 'On', text: 'Every member sees the listings. The usual rules decide who can apply and who can list.' },
}

/** Admin › Site settings › Opportunities section: off, administrators only or on. */
export function OpportunitiesModeForm({ initial }: { initial: OpportunitiesSetting }) {
  const [state, formAction, pending] = useActionState<SiteSettingsFormState<OpportunitiesSetting>, FormData>(saveOpportunitiesModeAction, { status: 'idle' })
  const current = state.values?.mode ?? initial.mode

  return (
    <form action={formAction} className="grid gap-4">
      <fieldset key={`${state.status}-${current}`} className="grid gap-2">
        <legend className="sr-only">Who can open Opportunities</legend>
        {OPPORTUNITIES_MODES.map((mode) => (
          <label key={mode} className="flex cursor-pointer items-start gap-3 rounded-xl border border-mist-200 px-4 py-3 transition hover:border-ocean-300 has-checked:border-ocean-500 has-checked:bg-ocean-50">
            <input type="radio" name="mode" value={mode} defaultChecked={mode === current} className="mt-1 size-4 accent-ocean-700" />
            <span>
              <span className="block text-sm font-semibold text-navy-950">{MODES[mode].label}</span>
              <span className="block text-sm text-muted">{MODES[mode].text}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {state.status === 'error' ? <p role="alert" className="text-sm font-semibold text-red-700">{state.message}</p> : null}
      <p role="status" aria-live="polite" className={state.status === 'success' ? 'text-sm font-semibold text-emerald-800' : 'sr-only'}>
        {state.status === 'success' ? state.message : ''}
      </p>
      <div>
        <button type="submit" disabled={pending} className={`${supportPrimaryButtonClass} max-md:w-full`}>
          {pending ? 'Saving…' : 'Save Opportunities setting'}
        </button>
      </div>
    </form>
  )
}
