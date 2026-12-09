import type { Metadata } from 'next'
import { organizationLogoUrl } from '@/features/organizations/organization-page-profile'
import { META_DESCRIPTION_MAX, indexableMetadata, metaDescription, plainText } from '@/lib/seo/meta'
import { jobClosedReason } from './job-lifecycle'
import { formatSalaryRange, salaryCurrency } from './salary'
import type { JobListing } from './types'

/**
 * Round H (H5): search metadata and schema.org JobPosting data for the public jobs list and job pages.
 *
 * - The jobs list and live job pages are indexable, with a canonical address and a plain-text description.
 * - A published job past its apply-by date or joining window stays readable but carries noindex, and its
 *   JobPosting keeps a validThrough in the past. Closed and deleted jobs are not found (404): Next.js 16
 *   pages cannot answer 410 Gone (only notFound / forbidden / unauthorized), and a 404 drops the page from
 *   search all the same.
 * - employmentType: jobs have no employment-type field. Sea jobs are fixed-term contracts (one voyage or
 *   tour of duty), so TEMPORARY; shore jobs are FULL_TIME.
 */

export const JOBS_INDEX_PATH = '/jobs'
export const JOBS_INDEX_TITLE = 'Maritime jobs'
export const JOBS_INDEX_DESCRIPTION = 'Live sea and shore jobs from maritime employers and recruiters: officers, engineers, ratings, cadets and shore roles, with salary and joining dates.'

const JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Job ids are UUIDs; anything else is not a job page (and never reaches the database). */
export function isJobId(value: string) {
  return JOB_ID.test(value)
}

export function jobPath(id: string) {
  return `/jobs/${id}`
}

export function jobsIndexMetadata(): Metadata {
  return indexableMetadata({ title: JOBS_INDEX_TITLE, description: metaDescription(JOBS_INDEX_DESCRIPTION), path: JOBS_INDEX_PATH })
}

type JobDescriptionFields = Pick<
  JobListing,
  'title' | 'rank' | 'companyName' | 'location' | 'vesselTypes' | 'urgent' | 'joiningFrom' | 'joiningUntil' | 'salaryMin' | 'salaryMax' | 'salaryCurrency' | 'salaryPeriod' | 'summary' | 'description'
>

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "2026-12-15" → "15 Dec 2026"; anything else → null. */
function shortDate(value: string | null) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '')
  const month = match ? MONTHS[Number(match[2]) - 1] : undefined
  return match && month ? `${Number(match[3])} ${month} ${match[1]}` : null
}

function joiningText(job: Pick<JobListing, 'joiningFrom' | 'joiningUntil'>) {
  const from = shortDate(job.joiningFrom)
  const until = shortDate(job.joiningUntil)
  if (from && until && from !== until) return `Joining ${from}–${until}.`
  if (from) return `Joining ${from}.`
  return until ? `Joining by ${until}.` : null
}

/**
 * SEO round 1: the job page's search snippet, built from the job's own facts so every job reads differently:
 * "Chief Officer job on LNG Carrier / Oil Tanker at Harbour Line, Singapore. Salary $9,000–11,000/month.
 * Joining 15 Jan 2027. Apply on Sea N Shore." At most 160 characters: when the facts do not fit, the least
 * useful ones go first (the closing call to action, the second vessel type, "Urgent", the place), then the text
 * is cut at a word. A job with no facts beyond its title falls back to its summary or description.
 */
export function jobMetaDescription(job: JobDescriptionFields) {
  const role = plainText(job.rank) || plainText(job.title)
  const company = plainText(job.companyName)
  const vessels = job.vesselTypes.map(plainText).filter(Boolean)
  const location = plainText(job.location)
  const salary = formatSalaryRange(job)
  const joining = joiningText(job)
  if (!role || (!vessels.length && !location && !salary && !joining)) {
    const fallback = metaDescription(job.summary, job.description)
    if (fallback || !role) return fallback
  }

  const build = (options: { cta: boolean; vesselCount: number; urgent: boolean; location: boolean }) => {
    const shown = vessels.slice(0, options.vesselCount)
    const lead = [
      options.urgent && job.urgent ? 'Urgent: ' : '',
      `${role} job`,
      shown.length ? ` on ${shown.join(' / ')}` : '',
      company ? ` at ${company}` : '',
      options.location && location ? `, ${location}` : '',
      '.',
    ].join('')
    return [lead.replace(/\.\.$/, '.'), salary ? `Salary ${salary}.` : null, joining, options.cta ? 'Apply on Sea N Shore.' : null]
      .filter(Boolean)
      .join(' ')
  }

  const attempts = [
    { cta: true, vesselCount: 2, urgent: true, location: true },
    { cta: false, vesselCount: 2, urgent: true, location: true },
    { cta: false, vesselCount: 1, urgent: true, location: true },
    { cta: false, vesselCount: 1, urgent: false, location: true },
    { cta: false, vesselCount: 1, urgent: false, location: false },
  ]
  for (const attempt of attempts) {
    const text = build(attempt)
    if (text.length <= META_DESCRIPTION_MAX) return text
  }
  return metaDescription(build(attempts[attempts.length - 1]!))
}

/** Title, description and canonical for a job page; noindex once the job no longer takes applications. */
/**
 * Round I (I1): the job's Portrait share image is its og:image while the job is public and open. The version is a
 * hash of what the image shows, so link previews fetch a new image after an edit.
 */
export function jobOpenGraphImagePath(job: JobListing) {
  const shown = JSON.stringify([
    job.title, job.companyName, job.companyLogoPath ?? null, job.location, job.salaryMin, job.salaryMax, job.salaryCurrency, job.salaryPeriod,
    job.urgent, job.vesselTypes, job.experienceMinYears, job.joiningFrom, job.joiningUntil, job.applyUntil, job.publishedAt,
  ])
  // FNV-1a: short and stable; only a cache key, not a secret.
  let hash = 0x811c9dc5
  for (let index = 0; index < shown.length; index += 1) hash = Math.imul(hash ^ shown.charCodeAt(index), 0x01000193)
  return `/api/jobs/${job.id}/og-image?v=${(hash >>> 0).toString(36)}`
}

export function jobMetadata(job: JobListing, today: string): Metadata {
  const closed = jobClosedReason(job, today)
  const metadata = indexableMetadata({
    title: `${job.title} at ${job.companyName}`,
    description: jobMetaDescription(job),
    path: jobPath(job.id),
    images: closed ? undefined : [jobOpenGraphImagePath(job)],
  })
  return closed ? { ...metadata, robots: { index: false, follow: true } } : metadata
}

/** The last day the job takes applications: the earlier of the apply-by date and the joining window end. */
export function jobLastDay(job: Pick<JobListing, 'applyUntil' | 'joiningFrom' | 'joiningUntil'>) {
  const joiningEnd = job.joiningUntil ?? job.joiningFrom
  if (job.applyUntil && joiningEnd) return job.applyUntil < joiningEnd ? job.applyUntil : joiningEnd
  return job.applyUntil ?? joiningEnd
}

const REMOTE = /\b(?:remote|work from home|wfh|telecommute|anywhere)\b/i
const WORLDWIDE = /^(?:worldwide|world wide|world-wide|global|various|international|multiple locations|onboard|on board|on-board|at sea|offshore)$/i
const COUNTRY_ALIASES: Record<string, string> = {
  uae: 'AE', 'u.a.e': 'AE', 'u.a.e.': 'AE', 'united arab emirates': 'AE', usa: 'US', 'u.s.a': 'US', 'u.s.a.': 'US', us: 'US', 'united states of america': 'US',
  uk: 'GB', 'u.k': 'GB', 'u.k.': 'GB', 'great britain': 'GB', england: 'GB', scotland: 'GB', wales: 'GB', ksa: 'SA', 'south korea': 'KR', korea: 'KR',
  russia: 'RU', vietnam: 'VN', holland: 'NL', 'the netherlands': 'NL', turkey: 'TR', 'czech republic': 'CZ', 'hong kong': 'HK', macau: 'MO',
}

/**
 * SEO round 1 (2a): ports and maritime cities that job and office locations often name without a country
 * ("Mumbai", "Dubai - Jebel Ali"), so the JobPosting can still give Google an addressCountry.
 */
const CITY_COUNTRIES: Record<string, string> = {
  mumbai: 'IN', 'navi mumbai': 'IN', bombay: 'IN', chennai: 'IN', madras: 'IN', kochi: 'IN', cochin: 'IN', kolkata: 'IN', calcutta: 'IN',
  delhi: 'IN', 'new delhi': 'IN', 'delhi ncr': 'IN', gurgaon: 'IN', gurugram: 'IN', noida: 'IN', pune: 'IN', bengaluru: 'IN', bangalore: 'IN',
  hyderabad: 'IN', goa: 'IN', visakhapatnam: 'IN', vizag: 'IN', kakinada: 'IN', kandla: 'IN', mundra: 'IN', paradip: 'IN', haldia: 'IN',
  tuticorin: 'IN', thoothukudi: 'IN', mangalore: 'IN', mangaluru: 'IN', ahmedabad: 'IN', vadodara: 'IN', jamnagar: 'IN', surat: 'IN',
  dubai: 'AE', 'abu dhabi': 'AE', sharjah: 'AE', fujairah: 'AE', 'jebel ali': 'AE', 'ras al khaimah': 'AE', ajman: 'AE',
  doha: 'QA', muscat: 'OM', sohar: 'OM', manama: 'BH', 'kuwait city': 'KW', riyadh: 'SA', jeddah: 'SA', dammam: 'SA', 'al khobar': 'SA', jubail: 'SA',
  aramco: 'SA', 'saudi aramco': 'SA', singapore: 'SG', 'hong kong': 'HK', shanghai: 'CN', ningbo: 'CN', qingdao: 'CN', busan: 'KR', tokyo: 'JP',
  manila: 'PH', colombo: 'LK', dhaka: 'BD', chittagong: 'BD', karachi: 'PK', 'kuala lumpur': 'MY', 'port klang': 'MY', jakarta: 'ID',
  rotterdam: 'NL', amsterdam: 'NL', antwerp: 'BE', hamburg: 'DE', bremen: 'DE', london: 'GB', aberdeen: 'GB', glasgow: 'GB', piraeus: 'GR',
  athens: 'GR', limassol: 'CY', valletta: 'MT', genoa: 'IT', oslo: 'NO', bergen: 'NO', stavanger: 'NO', copenhagen: 'DK', gothenburg: 'SE',
  houston: 'US', 'new york': 'US', 'fort lauderdale': 'US', miami: 'US', 'new orleans': 'US', vancouver: 'CA', sydney: 'AU', perth: 'AU',
  'cape town': 'ZA', durban: 'ZA', lagos: 'NG', mombasa: 'KE', 'port louis': 'MU', istanbul: 'TR',
}

let countryCodes: Map<string, string> | null = null

function placeKey(name: string) {
  const key = name.trim().toLowerCase().replace(/\s+/g, ' ')
  return COUNTRY_ALIASES[key] ? key : key.replace(/^the /, '')
}

/** English country name (or common short form, or an ISO code) → ISO 3166-1 alpha-2 code, from the runtime's region names. */
export function countryCode(name: string): string | null {
  const key = placeKey(name)
  if (!key) return null
  if (COUNTRY_ALIASES[key]) return COUNTRY_ALIASES[key]
  if (!countryCodes) {
    countryCodes = new Map()
    const names = new Intl.DisplayNames(['en'], { type: 'region' })
    for (let first = 65; first <= 90; first += 1) {
      for (let second = 65; second <= 90; second += 1) {
        const code = String.fromCharCode(first, second)
        try {
          const label = names.of(code)
          if (label && label !== code && !countryCodes.has(label.toLowerCase())) countryCodes.set(label.toLowerCase(), code)
        } catch {
          // Not a region code.
        }
      }
    }
  }
  const byName = countryCodes.get(key)
  if (byName) return byName
  // A two-letter code in capitals ("IN", "AE") is accepted when it names a country; "in" or "at" in a phrase is not.
  const code = name.trim()
  return /^[A-Z]{2}$/.test(code) && [...countryCodes.values()].includes(code) ? code : null
}

/** Names that point to one country but are not a place to put in an address. */
const NOT_A_PLACE = new Set(['aramco', 'saudi aramco'])

/** The country of a known port or maritime city ("Mumbai" → IN), or null. */
export function cityCountryCode(name: string): string | null {
  return CITY_COUNTRIES[placeKey(name)] ?? null
}

function isCity(name: string, country: string) {
  return cityCountryCode(name) === country && !NOT_A_PLACE.has(placeKey(name))
}

type PostalAddress = {
  '@type': 'PostalAddress'
  streetAddress?: string
  addressLocality?: string
  addressRegion?: string
  postalCode?: string
  addressCountry: string
}

/**
 * Free text → a PostalAddress whose addressCountry is always an ISO code, or null when no country can be named.
 * "Mumbai, India" → Mumbai, IN; "Saudi Arabia / ARAMCO" → SA; "Dubai - UAE" → Dubai, AE; "Mumbai (Andheri)" →
 * Mumbai, IN; "Rotterdam" → Rotterdam, NL. Commas separate locality from country; "/", "|", ";", " - " and
 * brackets separate alternatives or notes, which are only used to find the country.
 */
export function postalAddress(location: string): PostalAddress | null {
  const commaParts = location.replace(/[()[\]]/g, ',').split(',').map((part) => part.trim()).filter(Boolean)
  if (!commaParts.length) return null
  const tokens = (part: string) => part.split(/\s*[/|;]\s*|\s+[-–—]\s+/).map((token) => token.trim()).filter(Boolean)

  // The country: the right-most part (or a piece of it) that is a country name or code. The parts before it are
  // the locality; in the same part, only a known city counts ("Dubai - UAE"), not a note ("Saudi Arabia / ARAMCO").
  for (let index = commaParts.length - 1; index >= 0; index -= 1) {
    const pieces = tokens(commaParts[index]!)
    const country = pieces.map(countryCode).find(Boolean)
    if (!country) continue
    const sameCountryCities = pieces.filter((piece) => !countryCode(piece) && isCity(piece, country))
    const locality = [...commaParts.slice(0, index), ...sameCountryCities].join(', ')
    return { '@type': 'PostalAddress', ...(locality ? { addressLocality: locality } : {}), addressCountry: country }
  }

  // No country named: a known port or city gives one.
  const pieces = commaParts.flatMap(tokens)
  const country = pieces.map(cityCountryCode).find(Boolean)
  if (!country) return null
  const locality = pieces.filter((piece) => isCity(piece, country)).join(', ')
  return { '@type': 'PostalAddress', ...(locality ? { addressLocality: locality } : {}), addressCountry: country }
}

/**
 * SEO round 1 (2b): the employer's office for Google. The head office address the organization filled in (street,
 * town, region, postal code) with its country, else the organization's country set by Sea N Shore; the free-text
 * first office location fills in a missing town and is the whole answer when there is no structured address.
 */
export function officeAddress(job: Pick<JobListing, 'companyAddress' | 'companyLocation'>): PostalAddress | null {
  const parsed = job.companyLocation ? postalAddress(job.companyLocation) : null
  const structured = job.companyAddress
  const country = structured?.country ?? parsed?.addressCountry
  if (!country) return null
  const firstPart = job.companyLocation?.split(',')[0]?.trim() ?? ''
  const freeTextTown = parsed
    ? parsed.addressCountry === country ? parsed.addressLocality : undefined
    : firstPart && !REMOTE.test(firstPart) && !WORLDWIDE.test(firstPart) ? plainText(firstPart) : undefined
  const fields = {
    streetAddress: structured?.street,
    addressLocality: structured?.locality ?? freeTextTown,
    addressRegion: structured?.region,
    postalCode: structured?.postalCode,
  }
  return {
    '@type': 'PostalAddress',
    ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value)),
    addressCountry: country,
  }
}

function sameTown(a: PostalAddress, b: PostalAddress) {
  return a.addressCountry === b.addressCountry && Boolean(a.addressLocality) && a.addressLocality?.toLowerCase() === b.addressLocality?.toLowerCase()
}

function countryRequirements(job: JobListing) {
  const codes = [...new Set([...job.regions, job.location ?? ''].map((region) => region.trim()).filter(Boolean).flatMap((region) => {
    const code = countryCode(region) ?? postalAddress(region)?.addressCountry
    return code ? [code] : []
  }))]
  const names = new Intl.DisplayNames(['en'], { type: 'region' })
  return codes.map((code) => ({ '@type': 'Country', name: names.of(code) ?? code }))
}

/**
 * Where the job is, for Google: a Place with an ISO country, or remote work with the countries applicants may be
 * in. Null when neither can be named (Google rejects a JobPosting with neither, so the page then sends none).
 */
function locationFields(job: JobListing): Record<string, unknown> | null {
  const location = job.location?.trim() ?? ''
  const remote = REMOTE.test(location)
  const office = officeAddress(job)
  const place = (address: PostalAddress) => ({ '@type': 'Place', address })
  if (remote) {
    const countries = countryRequirements(job)
    // Google keeps TELECOMMUTE for fully remote work, and then needs the countries applicants may work from.
    if (countries.length) return { jobLocationType: 'TELECOMMUTE', applicantLocationRequirements: countries }
    return office ? { jobLocationType: 'TELECOMMUTE', jobLocation: place(office) } : null
  }
  const address = location && !WORLDWIDE.test(location) ? postalAddress(location) : null
  // A job in the office's own town takes the office's street, region and postal code too.
  if (address) return { jobLocation: place(office && sameTown(office, address) ? office : address) }
  // A "Worldwide" or onboard sea job, and a job that names no place, is listed at the employer's office.
  if (office) return { jobLocation: place(office) }
  const countries = countryRequirements(job)
  return countries.length ? { jobLocationType: 'TELECOMMUTE', applicantLocationRequirements: countries } : null
}

const SALARY_UNITS = { day: 'DAY', month: 'MONTH', year: 'YEAR' } as const

/** Google needs a valid ISO currency and a number; an amount in an unknown currency is left out. */
function baseSalary(job: JobListing) {
  const amounts = [job.salaryMin, job.salaryMax].filter((value): value is number => value !== null && Number.isFinite(value) && value > 0)
  const currency = salaryCurrency(job.salaryCurrency)
  if (!amounts.length || !currency) return null
  const unitText = job.salaryPeriod ? SALARY_UNITS[job.salaryPeriod] : undefined
  const [low, high] = [Math.min(...amounts), Math.max(...amounts)]
  const amount = low !== high ? { minValue: low, maxValue: high } : { value: low }
  return {
    '@type': 'MonetaryAmount',
    currency,
    value: { '@type': 'QuantitativeValue', ...amount, ...(unitText ? { unitText } : {}) },
  }
}

/**
 * schema.org JobPosting for a job page. `origin` is the public site origin (absolute URLs). Null when the job names
 * no place, office or country (Google would reject it).
 */
export function jobPostingJsonLd(job: JobListing, origin: string): Record<string, unknown> | null {
  const location = locationFields(job)
  if (!location) return null
  const description = [job.summary, job.description, job.requirements].map(plainText).filter(Boolean)
  const lastDay = jobLastDay(job)
  // Round H (H5): only a verified organization's logo is public (see /api/company-logo).
  const logo = job.companyId && job.companyVerified ? organizationLogoUrl({ id: job.companyId, logoPath: job.companyLogoPath ?? null, verified: true }) : null
  const salary = baseSalary(job)
  return {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    title: job.title,
    description: [...new Set(description)].join('\n\n'),
    datePosted: job.publishedAt ?? job.createdAt,
    ...(lastDay ? { validThrough: `${lastDay}T23:59:59Z` } : {}),
    employmentType: job.domain === 'sea' ? 'TEMPORARY' : 'FULL_TIME',
    hiringOrganization: {
      '@type': 'Organization',
      name: job.companyName,
      ...(job.companyId && job.companySlug ? { sameAs: `${origin}/organizations/${job.companySlug}` } : {}),
      ...(logo ? { logo: `${origin}${logo}` } : {}),
    },
    ...location,
    ...(salary ? { baseSalary: salary } : {}),
    ...(job.easyApply ? { directApply: true } : {}),
    identifier: { '@type': 'PropertyValue', name: 'Sea N Shore', value: job.id },
    url: `${origin}${jobPath(job.id)}`,
  }
}
