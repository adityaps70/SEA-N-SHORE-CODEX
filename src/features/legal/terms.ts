/**
 * The version of the Terms of Use and Privacy Policy a member accepts: the "Last updated" date on /terms and /privacy.
 * Change it (to the new date) whenever either page changes in a way members must accept again.
 */
export const TERMS_VERSION = '2026-12-13'

export type TermsAcceptanceSource = 'web_onboarding' | 'app'

/** Shown when the member did not tick the box (web onboarding, and the app later). */
export const TERMS_ACCEPTANCE_REQUIRED_MESSAGE = 'Tick the box to confirm you are 18 or older and agree to the Terms of Use and Privacy Policy.'
