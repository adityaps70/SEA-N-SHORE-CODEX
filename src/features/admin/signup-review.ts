import type { QueryResultRow } from 'pg'
import { isBlockedEmail, reservedWordIn } from '@/features/auth/signup-rules'
import { query as databaseQuery } from '@/lib/db/client'

/**
 * Sign-up protection, rule 8 (owner, 1 Dec): Admin › Users › Sign-up review. Existing accounts that today's rules
 * would refuse: an email address on the blocked domain list, or a reserved word in the name or username (whole
 * words). Load-test accounts and deleted account records are left out. Nothing is blocked or suspended; the page
 * shows how many accounts each rule finds and links to each account. Email addresses stay in this module: the page
 * receives names, usernames and ids only.
 */
type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

export const SIGNUP_REVIEW_SCAN_LIMIT = 5000

export type SignupReviewCandidate = {
  id: string
  fullName: string
  slug: string | null
  isAdministrator: boolean
  emails: readonly string[]
}

export type SignupReviewAccount = { id: string; fullName: string; slug: string | null; isAdministrator: boolean }

export type SignupReviewResult = {
  scanned: number
  truncated: boolean
  blockedEmail: SignupReviewAccount[]
  reservedName: Array<SignupReviewAccount & { word: string }>
}

function publicFields(candidate: SignupReviewCandidate): SignupReviewAccount {
  return { id: candidate.id, fullName: candidate.fullName, slug: candidate.slug, isAdministrator: candidate.isAdministrator }
}

/** Pure: which accounts each rule finds. Apple's private relay is never matched (isBlockedEmail). */
export function matchSignupReview(
  candidates: readonly SignupReviewCandidate[],
  rules: { blockedEmailDomains: readonly string[]; reservedWords: readonly string[] },
): Pick<SignupReviewResult, 'blockedEmail' | 'reservedName'> {
  const blockedEmail: SignupReviewResult['blockedEmail'] = []
  const reservedName: SignupReviewResult['reservedName'] = []
  for (const candidate of candidates) {
    if (candidate.emails.some((email) => isBlockedEmail(email, rules.blockedEmailDomains))) blockedEmail.push(publicFields(candidate))
    const word = reservedWordIn(candidate.fullName, rules.reservedWords) ?? (candidate.slug ? reservedWordIn(candidate.slug, rules.reservedWords) : null)
    if (word) reservedName.push({ ...publicFields(candidate), word })
  }
  return { blockedEmail, reservedName }
}

export function createSignupReviewRepository(input: { query?: Query } = {}) {
  const queryRows: Query = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values))

  return {
    /** The newest accounts (at most SIGNUP_REVIEW_SCAN_LIMIT) with every sign-in email. Platform administrators only. */
    async listCandidates(adminId: string): Promise<{ candidates: SignupReviewCandidate[]; truncated: boolean }> {
      const allowed = await queryRows(
        `select true as allowed from public.user_roles where user_id = $1 and role::text = 'administrator' limit 1`,
        [adminId],
      )
      if (!allowed.length) throw new Error('admin_forbidden')
      const rows = await queryRows(
        `select
           p.id,
           p.full_name,
           p.slug,
           exists (
             select 1 from public.user_roles ur where ur.user_id = p.id and ur.role::text = 'administrator'
           ) as is_administrator,
           coalesce(
             (select array_agg(ia.email) from public.identity_accounts ia where ia.profile_id = p.id and ia.email is not null),
             '{}'::text[]
           ) as emails
         from public.profiles p
         where not p.is_load_test
           and p.account_status <> 'deletion_requested'
         order by p.created_at desc, p.id
         limit $1`,
        [SIGNUP_REVIEW_SCAN_LIMIT + 1],
      )
      return {
        truncated: rows.length > SIGNUP_REVIEW_SCAN_LIMIT,
        candidates: rows.slice(0, SIGNUP_REVIEW_SCAN_LIMIT).map((row) => ({
          id: String(row.id),
          fullName: String(row.full_name ?? ''),
          slug: row.slug ? String(row.slug) : null,
          isAdministrator: row.is_administrator === true,
          emails: Array.isArray(row.emails) ? row.emails.map(String) : [],
        })),
      }
    },
  }
}

export const signupReviewRepository = createSignupReviewRepository()

/** The page's data: counts and accounts per rule, never an email address. */
export async function loadSignupReview(
  adminId: string,
  rules: { blockedEmailDomains: readonly string[]; reservedWords: readonly string[] },
  repository: Pick<ReturnType<typeof createSignupReviewRepository>, 'listCandidates'> = signupReviewRepository,
): Promise<SignupReviewResult> {
  const { candidates, truncated } = await repository.listCandidates(adminId)
  return { scanned: candidates.length, truncated, ...matchSignupReview(candidates, rules) }
}
