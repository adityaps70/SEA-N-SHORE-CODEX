'use server'

import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { firstPlainIssue } from '@/lib/validation/plain-messages'
import { requireAwsUser } from '@/features/auth/aws-queries'
import { ADMIN_MFA_REQUIRED_MESSAGE, adminActionMfaMissing } from '@/features/admin/mfa-gate'
import { adminRepository } from '@/features/admin/repository'
import { TEST_ACCOUNT_FLAG_MISSING_MESSAGE, TestAccountFlagMissingError } from '@/features/profiles/test-account-flag'

/**
 * Test / tutorial accounts (owner, Dec 2026; migration 0125): Admin › Users › a member › "Test / tutorial account".
 * A platform administrator (with the admin authenticator check) marks or unmarks an account. A marked account still
 * signs in and uses everything; other members cannot find it in people search, suggestions, the @-mention and
 * photo-tag pickers, community member lists, the sitemap or member counts. The repository re-checks the role and
 * writes the change, with the reason, to the account's history in the audit log.
 */
export type TestAccountActionState = { status: 'idle' | 'saved' | 'error'; message?: string; revision: number }

const TEST_ACCOUNT_REASON_MAX = 500

const testAccountSchema = z.object({
  profileId: z.string().uuid(),
  testAccount: z.enum(['on', 'off'], { error: 'Choose whether this is a test / tutorial account.' }),
  reason: z.string().trim()
    .min(5, 'Say why, in at least 5 characters (it goes into the audit log).')
    .max(TEST_ACCOUNT_REASON_MAX, `Keep the reason under ${TEST_ACCOUNT_REASON_MAX} characters.`),
})

function errorMessage(error: unknown) {
  if (error instanceof TestAccountFlagMissingError) return TEST_ACCOUNT_FLAG_MISSING_MESSAGE
  const code = error instanceof Error ? error.message : ''
  if (code === 'admin_forbidden') return 'Only Sea N Shore administrators can mark a test / tutorial account.'
  if (code === 'admin_user_not_found') return 'This user could not be found.'
  if (code === 'admin_user_deleted') return 'This account has already been permanently deleted.'
  return 'The test / tutorial setting could not be saved. Nothing was changed. Please try again.'
}

export async function setTestAccountAction(previous: TestAccountActionState, formData: FormData): Promise<TestAccountActionState> {
  const revision = previous.revision + 1
  const parsed = testAccountSchema.safeParse({
    profileId: formData.get('profileId'),
    testAccount: formData.get('testAccount') ?? undefined,
    reason: typeof formData.get('reason') === 'string' ? formData.get('reason') : '',
  })
  if (!parsed.success) return { status: 'error', message: firstPlainIssue(parsed.error, 'Check the form and try again.'), revision }

  let adminId: string
  try {
    adminId = (await requireAwsUser()).id
  } catch {
    return { status: 'error', message: 'Your session may have expired. Sign in again.', revision }
  }
  if (await adminActionMfaMissing(adminId)) return { status: 'error', message: ADMIN_MFA_REQUIRED_MESSAGE, revision }

  const testAccount = parsed.data.testAccount === 'on'
  let changed: boolean
  try {
    changed = await adminRepository.setUserTestAccount(adminId, parsed.data.profileId, testAccount, parsed.data.reason)
  } catch (error) {
    return { status: 'error', message: errorMessage(error), revision }
  }

  revalidatePath(`/admin/users/${parsed.data.profileId}`)
  revalidatePath('/admin/users')
  if (!changed) {
    return { status: 'saved', message: testAccount ? 'This account was already a test / tutorial account.' : 'This account was already not a test / tutorial account.', revision }
  }
  return {
    status: 'saved',
    message: testAccount
      ? 'Marked as a test / tutorial account. Other members can no longer find it.'
      : 'No longer a test / tutorial account. Other members can find it again.',
    revision,
  }
}
