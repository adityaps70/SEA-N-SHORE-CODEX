'use client'

import Link from 'next/link'
import { useActionState, useId, useState } from 'react'
import { supportInputClass, supportPrimaryButtonClass } from '@/features/support/components/form-styles'
import { bulkSuspendAccountsAction, type BulkSuspendState } from '../bulk-suspend-actions'
import type { LinkedAccountGroup } from '../linked-accounts'
import type { AdminUserStatus } from '../repository'
import { AdminChip, AdminPanel, formatAdminDate, type AdminChipTone } from './admin-ui'

const STATUS_LABELS: Record<AdminUserStatus, string> = {
  active: 'Active',
  restricted: 'Restricted',
  suspended: 'Suspended',
  deletion_requested: 'Deleted',
}

const STATUS_TONES: Record<AdminUserStatus, AdminChipTone> = {
  active: 'success',
  restricted: 'warning',
  suspended: 'danger',
  deletion_requested: 'neutral',
}

const FAILURE_LABELS: Record<string, string> = {
  not_found: 'not found',
  deleted: 'already deleted',
  sign_out_incomplete: 'suspended, but a sign-in could not be turned off (suspend again to retry)',
  error: 'could not be suspended, try again',
}

const MAX_SELECTED = 100

/**
 * Sign-up protection, rules 6 and 7 (owner, 1 Dec): the possibly linked accounts, with a checkbox per account and
 * Suspend selected (a reason is required and goes into the audit log). Administrators cannot be selected.
 */
export function LinkedAccountsForm({ groups }: { groups: LinkedAccountGroup[] }) {
  const [state, formAction, pending] = useActionState<BulkSuspendState, FormData>(bulkSuspendAccountsAction, { status: 'idle', revision: 0, completed: 0 })
  // A selection belongs to the suspend it was made after, so it clears once a suspend has finished (not on an error).
  const [selection, setSelection] = useState<{ after: number; ids: ReadonlySet<string> }>({ after: 0, ids: new Set() })
  const selected = selection.after === state.completed ? selection.ids : new Set<string>()
  const [reason, setReason] = useState('')
  const id = useId()
  const names = new Map(groups.flatMap((group) => group.accounts.map((account) => [account.id, account.fullName] as const)))

  function toggle(accountId: string, checked: boolean) {
    setSelection((current) => {
      const next = new Set(current.after === state.completed ? current.ids : [])
      if (checked) next.add(accountId)
      else next.delete(accountId)
      return { after: state.completed, ids: next }
    })
  }

  return (
    <form action={formAction} className="space-y-4">
      {groups.map((group, index) => (
        <AdminPanel key={`${group.label}-${index}`}>
          <fieldset>
            <legend className="flex w-full flex-wrap items-center gap-2 border-b border-mist-100 bg-mist-50/70 px-4 py-2.5 text-sm font-semibold text-navy-950">
              <span>Group {group.label}</span>
              <AdminChip tone="info">{group.size} accounts</AdminChip>
              <span className="font-normal text-muted">newest {formatAdminDate(group.newestCreatedAt, true)}</span>
            </legend>
            <ul className="divide-y divide-mist-100">
              {group.accounts.map((account) => {
                const checkboxId = `${id}-${index}-${account.id}`
                return (
                  <li key={account.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-sm">
                    <input
                      id={checkboxId}
                      type="checkbox"
                      name="profileId"
                      value={account.id}
                      disabled={account.isAdministrator || account.status === 'suspended' || account.status === 'deletion_requested'}
                      checked={selected.has(account.id)}
                      onChange={(event) => toggle(account.id, event.target.checked)}
                      className="size-4"
                      aria-label={`Select ${account.fullName}`}
                    />
                    <Link href={`/admin/users/${account.id}`} className="font-semibold text-navy-950 hover:text-ocean-700 hover:underline">
                      {account.fullName || 'Unnamed account'}
                    </Link>
                    {account.slug ? <span className="text-muted">@{account.slug}</span> : null}
                    {account.isAdministrator ? <AdminChip tone="info">Admin</AdminChip> : null}
                    <AdminChip tone={STATUS_TONES[account.status]}>{STATUS_LABELS[account.status]}</AdminChip>
                    <span className="text-muted sm:ml-auto">Joined {formatAdminDate(account.createdAt, true)}</span>
                  </li>
                )
              })}
            </ul>
          </fieldset>
        </AdminPanel>
      ))}

      <AdminPanel className="grid gap-3 p-4 sm:p-5">
        <h3 className="text-base font-semibold text-navy-950">Suspend selected</h3>
        <p className="text-sm text-muted">
          Each account is suspended as with the Suspend control on its page: signed out everywhere and unable to sign in until
          an administrator restores it. Administrators cannot be suspended here.
        </p>
        <div className="grid gap-1.5">
          <label htmlFor={`${id}-reason`} className="text-sm font-medium text-navy-900">Reason (goes into the audit log)</label>
          <textarea
            id={`${id}-reason`}
            name="reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            rows={3}
            minLength={10}
            maxLength={2000}
            required
            aria-invalid={Boolean(state.fieldErrors?.reason)}
            aria-describedby={state.fieldErrors?.reason ? `${id}-reason-error` : undefined}
            className={`${supportInputClass} py-2.5`}
          />
          {state.fieldErrors?.reason ? <p id={`${id}-reason-error`} className="text-sm text-red-700">{state.fieldErrors.reason}</p> : null}
          {state.fieldErrors?.profileIds ? <p className="text-sm text-red-700">{state.fieldErrors.profileIds}</p> : null}
        </div>
        {state.status === 'error' && !state.fieldErrors ? <p role="alert" className="text-sm text-red-700">{state.message}</p> : null}
        <div role="status" aria-live="polite" className={state.status === 'done' ? 'grid gap-1 text-sm' : 'sr-only'}>
          {state.status === 'done' ? (
            <>
              <p className="font-semibold text-emerald-800">{state.message}</p>
              {state.outcome?.failures.length ? (
                <ul className="list-disc pl-5 text-red-800">
                  {state.outcome.failures.map((failure) => (
                    <li key={failure.id}>
                      <Link href={`/admin/users/${failure.id}`} className="font-semibold hover:underline">{names.get(failure.id) ?? failure.id}</Link>
                      {`: ${FAILURE_LABELS[failure.reason] ?? failure.reason}`}
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={pending || selected.size === 0 || selected.size > MAX_SELECTED}
            className={`${supportPrimaryButtonClass} max-md:w-full`}
          >
            {pending ? 'Suspending…' : `Suspend selected (${selected.size})`}
          </button>
          {selected.size > MAX_SELECTED ? <span className="text-sm text-red-700">Select at most {MAX_SELECTED} accounts at a time.</span> : null}
        </div>
      </AdminPanel>
    </form>
  )
}
