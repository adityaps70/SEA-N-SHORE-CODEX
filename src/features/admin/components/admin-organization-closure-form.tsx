'use client'

import { useActionState } from 'react'
import { Button } from '@/components/ui/button'
import { ORGANIZATION_CLOSURE_REASON_MAX } from '@/features/organizations/organization-closure'
import {
  closeOrganizationAction,
  reopenOrganizationAction,
  type OrganizationClosureActionState,
} from '../organization-closure-actions'

const FIELD_CLASS = 'mt-1 w-full rounded-lg border border-mist-200 bg-white px-3 py-2 text-sm text-navy-950 outline-none focus:border-ocean-400 focus:ring-2 focus:ring-ocean-100'

/**
 * Organization closure (0116): Admin › Organizations › Close organization. A reason and a confirmation tick are
 * required; the server checks both again, with the administrator's MFA step-up, and writes the audit log.
 */
export function AdminOrganizationClosureForm({
  companyId,
  organizationName,
  mode,
}: {
  companyId: string
  organizationName: string
  mode: 'close' | 'reopen'
}) {
  const [state, formAction, pending] = useActionState<OrganizationClosureActionState, FormData>(
    mode === 'close' ? closeOrganizationAction : reopenOrganizationAction,
    { status: 'idle', revision: 0 },
  )
  const verb = mode === 'close' ? 'Close' : 'Reopen'
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <input type="hidden" name="companyId" value={companyId} />
      <div className="text-sm font-medium text-navy-900">
        <label htmlFor="organization-closure-reason" className="block">Reason</label>
        <textarea
          id="organization-closure-reason"
          name="reason"
          required
          maxLength={ORGANIZATION_CLOSURE_REASON_MAX}
          rows={3}
          className={FIELD_CLASS}
          placeholder={mode === 'close' ? 'Why this organization is being closed' : 'Why this organization is being reopened'}
        />
        <span className="mt-1 block text-xs font-normal text-muted">Kept in the audit log. Plain words, no personal details.</span>
      </div>
      <label className="flex items-start gap-2 text-sm text-navy-900">
        <input type="checkbox" name="confirm" value="yes" required className="mt-0.5 size-4 rounded border-mist-300" />
        <span>
          {mode === 'close'
            ? <>I want to close <strong>{organizationName}</strong>. Its page, jobs, courses and posts will be hidden and its workspace closed. Nothing is deleted.</>
            : <>I want to reopen <strong>{organizationName}</strong>. Its page, listings and workspace will come back.</>}
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" variant={mode === 'close' ? 'primary' : 'secondary'} disabled={pending || state.status === 'saved'}>
          {pending ? `${verb === 'Close' ? 'Closing' : 'Reopening'}…` : `${verb} organization`}
        </Button>
        <p role="status" aria-live="polite" className={`text-sm ${state.status === 'error' ? 'text-red-700' : 'text-muted'}`}>
          {state.status === 'idle' ? '' : state.message}
        </p>
      </div>
    </form>
  )
}
