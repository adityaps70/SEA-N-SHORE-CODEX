import type { LinkedOrganization } from '@/features/profiles/organization-link'
import { plainFieldErrors } from '@/lib/validation/plain-messages'
import { unclaimedOrganizationSchema, UNCLAIMED_ORGANIZATIONS_PER_DAY, type UnclaimedOrganizationInput } from './unclaimed-organization-policy'
import { UnclaimedOrganizationError, unclaimedOrganizationRepository, type UnclaimedOrganizationRepository } from './unclaimed-organization-repository'

/**
 * "I just work there" (Add your organization), for a member the caller has already identified. The website's server
 * action (unclaimed-organization-actions.ts) resolves the member from the cookie session and calls this; the mobile
 * app (POST /api/mobile/v1/profile { action: 'addOrganization' }) calls it for the member behind the bearer token.
 * Nothing here reads a session or revalidates a page.
 */
export type CreateUnclaimedOrganizationOutcome =
  | { ok: true; organization: LinkedOrganization }
  | {
      ok: false
      /** invalid: field errors · duplicate_name: choose `existing` · in_review · daily_limit · failed: not saved. */
      reason: 'invalid' | 'duplicate_name' | 'in_review' | 'daily_limit' | 'failed'
      error: string
      fieldErrors?: Record<string, string[]>
      /** The organization that already has this name, to choose instead. */
      existing?: LinkedOrganization
    }

export const UNCLAIMED_ORGANIZATION_INVALID = 'Please correct the highlighted information and try again.'
export const UNCLAIMED_ORGANIZATION_FAILED = 'We could not add this organization. Check your connection and try again.'

export function unclaimedOrganizationErrorMessage(error: UnclaimedOrganizationError): string {
  switch (error.code) {
    case 'organization_duplicate_name':
      return `${error.existing?.name ?? 'An organization with this name'} is already on Sea N Shore. Choose it instead of adding it again.`
    case 'organization_duplicate_in_review':
      return 'An organization with this name is already waiting for Sea N Shore review. Type the name without choosing from the list for now.'
    case 'unclaimed_organization_rate_limited':
      return `You can add up to ${UNCLAIMED_ORGANIZATIONS_PER_DAY} organizations a day. Try again tomorrow, or type the name without choosing from the list.`
    default:
      return UNCLAIMED_ORGANIZATION_FAILED
  }
}

function reasonFor(error: UnclaimedOrganizationError) {
  switch (error.code) {
    case 'organization_duplicate_name':
      return 'duplicate_name' as const
    case 'organization_duplicate_in_review':
      return 'in_review' as const
    case 'unclaimed_organization_rate_limited':
      return 'daily_limit' as const
    default:
      return 'failed' as const
  }
}

/** Checks the form, then adds the unclaimed organization (name conflicts and the daily limit checked by the repository). */
export async function createUnclaimedOrganizationFor(
  userId: string,
  input: UnclaimedOrganizationInput,
  repository: Pick<UnclaimedOrganizationRepository, 'createUnclaimedOrganization'> = unclaimedOrganizationRepository,
): Promise<CreateUnclaimedOrganizationOutcome> {
  const parsed = unclaimedOrganizationSchema.safeParse(input)
  if (!parsed.success) return { ok: false, reason: 'invalid', error: UNCLAIMED_ORGANIZATION_INVALID, fieldErrors: plainFieldErrors(parsed.error) }
  try {
    return { ok: true, organization: await repository.createUnclaimedOrganization(userId, parsed.data) }
  } catch (error) {
    if (!(error instanceof UnclaimedOrganizationError)) return { ok: false, reason: 'failed', error: UNCLAIMED_ORGANIZATION_FAILED }
    const message = unclaimedOrganizationErrorMessage(error)
    return {
      ok: false,
      reason: reasonFor(error),
      error: message,
      ...(error.code === 'organization_duplicate_name' ? { fieldErrors: { name: [message] } } : {}),
      ...(error.existing ? { existing: error.existing } : {}),
    }
  }
}
