'use server'

import { randomUUID } from 'node:crypto'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { query as databaseQuery } from '@/lib/db/client'
import { requirePlatformAdministratorUser } from './access'
import { recordAdminAudit } from './admin-audit'
import { adminRepository } from './repository'
import { runtimeAdminUserControlService } from './runtime-user-control-service'
import { AdminSignInControlError } from './sign-in-control-error'

/**
 * Sign-up protection, rule 7 (owner, 1 Dec): Admin › Users › Possibly linked accounts › Suspend selected. Platform
 * administrators with admin MFA only. Each account goes through the same suspendAccount service as the single
 * Suspend control (database status first, then every Cognito sign-in disabled and signed out, one account.suspended
 * audit row each); administrators (the acting one included) are refused exactly as there. One more audit row,
 * account.bulk_suspended, records the batch. Nothing here runs automatically.
 */
export type BulkSuspendFailure = { id: string; reason: 'not_found' | 'deleted' | 'sign_out_incomplete' | 'error' }

export type BulkSuspendOutcome = {
  requested: number
  suspended: number
  skippedAdmin: number
  alreadySuspended: number
  failed: number
  failures: BulkSuspendFailure[]
}

export type BulkSuspendState = {
  status: 'idle' | 'done' | 'error'
  message?: string
  fieldErrors?: { profileIds?: string; reason?: string }
  outcome?: BulkSuspendOutcome
  revision: number
  /** How many suspends have finished: the page clears its selection when this goes up. */
  completed: number
}

const MAX_ACCOUNTS = 100
const CONCURRENCY = 5

const inputSchema = z.object({
  profileIds: z
    .array(z.string().uuid({ error: 'Choose accounts from the list.' }))
    .min(1, { error: 'Select at least one account.' })
    .max(MAX_ACCOUNTS, { error: `Select at most ${MAX_ACCOUNTS} accounts at a time.` }),
  // The same rule as the single Suspend control (api/admin/users/[profileId]/status).
  reason: z.string().trim().min(10, { error: 'Add a clear reason of at least 10 characters.' }).max(2000, { error: 'Keep the reason under 2,000 characters.' }),
})

type AccountResult = 'suspended' | 'skipped_admin' | 'already_suspended' | BulkSuspendFailure['reason']

async function suspendOne(adminId: string, profileId: string, reason: string): Promise<AccountResult> {
  try {
    const target = await adminRepository.getAdminUser(adminId, profileId)
    if (!target) return 'not_found'
    if (target.id === adminId || target.isAdministrator) return 'skipped_admin'
    if (target.status === 'suspended') return 'already_suspended'
    if (target.status === 'deletion_requested') return 'deleted'
    await runtimeAdminUserControlService.suspendAccount(adminId, profileId, reason)
    return 'suspended'
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    if (code === 'admin_user_self_action_forbidden' || code === 'admin_user_target_administrator_forbidden') return 'skipped_admin'
    if (code === 'admin_user_not_found') return 'not_found'
    if (code === 'admin_user_deleted') return 'deleted'
    // The account is suspended in the database, but a sign-in could not be turned off: suspend it again to retry.
    if (error instanceof AdminSignInControlError) return 'sign_out_incomplete'
    console.error('[admin_bulk_suspend_account_failed]', { name: error instanceof Error ? error.name.slice(0, 60) : 'unknown' })
    return 'error'
  }
}

function summary(outcome: BulkSuspendOutcome) {
  const parts = [`${outcome.suspended} suspended`]
  if (outcome.alreadySuspended) parts.push(`${outcome.alreadySuspended} already suspended`)
  if (outcome.skippedAdmin) parts.push(`${outcome.skippedAdmin} skipped (administrators)`)
  if (outcome.failed) parts.push(`${outcome.failed} not suspended`)
  return `${parts.join(', ')}.`
}

export async function bulkSuspendAccountsAction(previous: BulkSuspendState, formData: FormData): Promise<BulkSuspendState> {
  const revision = previous.revision + 1
  const completed = previous.completed
  let adminId: string
  try {
    adminId = (await requirePlatformAdministratorUser()).id
  } catch {
    return { status: 'error', message: 'Only platform administrators with an authenticator app can suspend accounts.', revision, completed }
  }

  const parsed = inputSchema.safeParse({
    profileIds: [...new Set(formData.getAll('profileId').map(String))],
    reason: String(formData.get('reason') ?? ''),
  })
  if (!parsed.success) {
    const fieldErrors: NonNullable<BulkSuspendState['fieldErrors']> = {}
    for (const issue of parsed.error.issues) {
      const key = issue.path[0] === 'reason' ? 'reason' : 'profileIds'
      fieldErrors[key] ??= issue.message
    }
    return { status: 'error', message: 'Nothing was suspended. Please fix the form and try again.', fieldErrors, revision, completed }
  }
  const { profileIds, reason } = parsed.data

  const results: AccountResult[] = []
  for (let start = 0; start < profileIds.length; start += CONCURRENCY) {
    const chunk = profileIds.slice(start, start + CONCURRENCY)
    results.push(...await Promise.all(chunk.map((profileId) => suspendOne(adminId, profileId, reason))))
  }

  const failures: BulkSuspendFailure[] = profileIds.flatMap((id, index) => {
    const result = results[index]!
    return result === 'suspended' || result === 'skipped_admin' || result === 'already_suspended' ? [] : [{ id, reason: result }]
  })
  const outcome: BulkSuspendOutcome = {
    requested: profileIds.length,
    suspended: results.filter((result) => result === 'suspended').length,
    skippedAdmin: results.filter((result) => result === 'skipped_admin').length,
    alreadySuspended: results.filter((result) => result === 'already_suspended').length,
    failed: failures.length,
    failures,
  }

  try {
    await recordAdminAudit((text, values) => databaseQuery(text, values), {
      actorId: adminId,
      actorRole: 'platform_admin',
      section: 'users',
      country: null,
      action: 'account.bulk_suspended',
      targetType: 'user_account_batch',
      targetId: randomUUID(),
      metadata: {
        count: profileIds.length,
        reason,
        ids: profileIds,
        suspended: outcome.suspended,
        skippedAdmin: outcome.skippedAdmin,
        alreadySuspended: outcome.alreadySuspended,
        failed: outcome.failed,
      },
    })
  } catch (error) {
    // Each suspended account already has its own account.suspended row.
    console.error('[admin_bulk_suspend_audit_failed]', { code: (error as { code?: string } | null)?.code ?? null })
  }

  revalidatePath('/admin/users/linked')
  revalidatePath('/admin/users')
  return { status: 'done', message: summary(outcome), outcome, revision, completed: completed + 1 }
}
