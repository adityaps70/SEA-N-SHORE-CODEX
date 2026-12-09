import { countryName, isCountryCode } from '@/features/countries/catalog'

/**
 * SEO round 1 (2b): an organization's head office postal address, kept in companies.organization_details.headOffice
 * (no new columns). Optional; owners fill it in on the organization page form. Search engines read it in the
 * organization's structured data and as the place of the organization's jobs (Google Jobs wants a street,
 * town, region, postal code and an ISO country). Every part is plain text; the country is an ISO 3166-1 code.
 */
export type HeadOfficeAddress = {
  street?: string
  locality?: string
  region?: string
  postalCode?: string
  country?: string
}

export const HEAD_OFFICE_LIMITS = { street: 200, locality: 100, region: 100, postalCode: 20 } as const

function text(value: unknown, max: number) {
  if (typeof value !== 'string') return undefined
  const clean = value.replace(/\s+/g, ' ').trim()
  return clean && clean.length <= max ? clean : undefined
}

/** The stored head office, or null when nothing usable is stored. */
export function parseHeadOffice(value: unknown): HeadOfficeAddress | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const address: HeadOfficeAddress = {}
  const street = text(record.street, HEAD_OFFICE_LIMITS.street)
  const locality = text(record.locality, HEAD_OFFICE_LIMITS.locality)
  const region = text(record.region, HEAD_OFFICE_LIMITS.region)
  const postalCode = text(record.postalCode, HEAD_OFFICE_LIMITS.postalCode)
  if (street) address.street = street
  if (locality) address.locality = locality
  if (region) address.region = region
  if (postalCode) address.postalCode = postalCode
  if (isCountryCode(record.country)) address.country = record.country
  return Object.keys(address).length ? address : null
}

/** One line for the organization page: "12 Marine Drive, Mumbai, Maharashtra 400001, India". Null when empty. */
export function formatHeadOffice(address: HeadOfficeAddress | null | undefined) {
  if (!address) return null
  const regionLine = [address.region, address.postalCode].filter(Boolean).join(' ')
  const parts = [address.street, address.locality, regionLine, countryName(address.country)].filter(Boolean)
  return parts.length ? parts.join(', ') : null
}
