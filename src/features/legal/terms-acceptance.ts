import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import { TERMS_VERSION, type TermsAcceptanceSource } from './terms'

export { TERMS_ACCEPTANCE_REQUIRED_MESSAGE, TERMS_VERSION, type TermsAcceptanceSource } from './terms'

type TermsQuery = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

/** 42P01: public.terms_acceptances is not there yet (migration 0123). */
function isMissingTable(error: unknown) {
  return (error as { code?: string } | null)?.code === '42P01'
}

export function createTermsAcceptanceRepository(input: { query?: TermsQuery } = {}) {
  const queryRows: TermsQuery = input.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values))

  return {
    /**
     * Records that the member accepted this version. Accepting the same version again keeps the first time. Returns
     * false, without failing, before migration 0123 is applied.
     */
    async record(profileId: string, source: TermsAcceptanceSource, version = TERMS_VERSION): Promise<boolean> {
      try {
        await queryRows(
          `insert into public.terms_acceptances (profile_id, terms_version, source)
           values ($1, $2, $3)
           on conflict (profile_id, terms_version) do nothing`,
          [profileId, version, source],
        )
        return true
      } catch (error) {
        if (isMissingTable(error)) return false
        throw error
      }
    },

    /** Whether the member accepted this version; null when that cannot be known yet (before migration 0123). */
    async hasAccepted(profileId: string, version = TERMS_VERSION): Promise<boolean | null> {
      try {
        const rows = await queryRows(
          `select 1 from public.terms_acceptances where profile_id = $1 and terms_version = $2 limit 1`,
          [profileId, version],
        )
        return rows.length > 0
      } catch (error) {
        if (isMissingTable(error)) return null
        throw error
      }
    },
  }
}

export type TermsAcceptanceRepository = ReturnType<typeof createTermsAcceptanceRepository>
export const termsAcceptanceRepository = createTermsAcceptanceRepository()
