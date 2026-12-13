import { isCountryCode, normaliseCountryText } from '@/features/countries/catalog'

/**
 * Auto-pay free trials (owner, 10 Dec): who counts as "outside India". Pure, so the rule is tested on its own; the
 * database reads are in trial-offer.ts. While the owner's switch (plan_trials_2027.trialsOutsideIndia) is off, a member
 * or organization outside India is not offered the auto-pay trial.
 *
 * Countries are stored as ISO 3166-1 alpha-2 codes (migration 0108: profiles.country_of_residence, profiles.nationality
 * and companies.country, each '^[A-Z]{2}$' or null). A written name ("India") is accepted too, so a value from another
 * source never turns an Indian member into a foreign one. Anything empty or unreadable is "not known".
 */

/** true: India; false: another country; null: not known (empty, or not a country we can read). */
export function countryIsIndia(value: string | null | undefined): boolean | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if (/^[A-Za-z]{2}$/.test(trimmed)) {
    const code = trimmed.toUpperCase()
    // Only a real country code counts (XX, the "unknown country" some sources use, is not one).
    return isCountryCode(code) ? code === 'IN' : null
  }
  const text = normaliseCountryText(trimmed)
  if (text === 'india' || text === 'ind' || text === 'bharat') return true
  return null
}

/**
 * Creator Pro: the member's own countries. India when the country of residence OR the nationality is India (a seafarer
 * abroad or at sea with India on their profile stays in India), and when neither is known. Outside India only when at
 * least one of them is known and neither is India.
 */
export function memberOutsideIndia(countries: { countryOfResidence: string | null; nationality: string | null } | null | undefined): boolean {
  if (!countries) return false
  const residence = countryIsIndia(countries.countryOfResidence)
  const nationality = countryIsIndia(countries.nationality)
  if (residence === true || nationality === true) return false
  return residence === false || nationality === false
}

/** Organization Pro: the organization's country. India, or not known, is India. */
export function organizationOutsideIndia(country: string | null | undefined): boolean {
  return countryIsIndia(country) === false
}
