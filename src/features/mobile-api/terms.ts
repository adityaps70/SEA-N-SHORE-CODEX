import { z } from 'zod'
import { APP_VIEW_PAGES } from '@/features/app-view/paths'
import { TERMS_VERSION } from '@/features/legal/terms'
import { mobileError, mobileJson, readMobileJsonBody } from './http'

/**
 * Mobile app (API v1, Dec 2026): the required "I am 18 or older and I agree to the Terms of Use and Privacy Policy"
 * step. The owner decided (13 Dec) that existing members are not stopped on the website; in the app, anyone who has
 * not accepted the current version (TERMS_VERSION) sees this step on first sign-in and cannot go on without it.
 *
 * GET  /api/mobile/v1/terms  → `{ currentVersion, accepted, required, checkboxLabel, links }`
 * POST /api/mobile/v1/terms  `{ version, accepted: true }` → `{ accepted: true, version }`
 *
 * `accepted` is null before migration 0123 (the table is not there): then nothing can be recorded, so `required` is
 * false and the app does not ask on every launch. A POST for an older version (the Terms changed while the screen
 * was open) is refused with 409 `terms_changed`, so the member accepts the text that is current.
 */
export const TERMS_CHECKBOX_LABEL = 'I am 18 or older and I agree to the Terms of Use and Privacy Policy.'

export type MobileTermsRepository = {
  hasAccepted(profileId: string, version?: string): Promise<boolean | null>
  record(profileId: string, source: 'app', version?: string): Promise<boolean>
}

const acceptBody = z.object({ version: z.string().max(20), accepted: z.literal(true) })

export function createMobileTerms(input: { repository: MobileTermsRepository; siteOrigin: () => string }) {
  function links() {
    const origin = input.siteOrigin()
    // The app view of each page: no site header or footer, and no link to a page that sells.
    return { terms: new URL(APP_VIEW_PAGES['/terms'], origin).toString(), privacy: new URL(APP_VIEW_PAGES['/privacy'], origin).toString() }
  }

  return {
    async status(profileId: string): Promise<Response> {
      const accepted = await input.repository.hasAccepted(profileId, TERMS_VERSION)
      return mobileJson({
        currentVersion: TERMS_VERSION,
        accepted,
        required: accepted === false,
        checkboxLabel: TERMS_CHECKBOX_LABEL,
        links: links(),
      })
    },

    async accept(profileId: string, request: Request): Promise<Response> {
      const read = await readMobileJsonBody(request)
      if (!read.ok) return read.response
      const parsed = acceptBody.safeParse(read.body)
      if (!parsed.success) {
        return mobileError(400, 'invalid_request', 'Tick the box to confirm you are 18 or older and agree to the Terms of Use and Privacy Policy.')
      }
      if (parsed.data.version !== TERMS_VERSION) {
        return mobileError(409, 'terms_changed', 'Our Terms of Use or Privacy Policy changed. Please read and accept the current version.')
      }
      const recorded = await input.repository.record(profileId, 'app', TERMS_VERSION)
      if (!recorded) console.warn('[terms_acceptance_not_recorded]', { source: 'app', reason: 'table_missing' })
      return mobileJson({ accepted: true, version: TERMS_VERSION })
    },
  }
}
