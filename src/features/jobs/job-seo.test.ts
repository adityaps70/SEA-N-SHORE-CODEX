import { describe, expect, it } from 'vitest'
import { cityCountryCode, countryCode, officeAddress, isJobId, jobLastDay, jobMetaDescription, jobMetadata, jobPostingJsonLd, jobsIndexMetadata, postalAddress } from './job-seo'
import type { JobListing } from './types'

const ORIGIN = 'https://seanshore.example'

const base: JobListing = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Marine Superintendent',
  companyName: 'Harbour Line Shipping',
  companyId: '22222222-2222-4222-8222-222222222222',
  companySlug: 'harbour-line',
  companyLogoPath: 'companies/22222222-2222-4222-8222-222222222222/logo-abc123.webp',
  companyLocation: 'Mumbai, India',
  companyVerified: true,
  recruiterVerified: false,
  location: 'Mumbai, India',
  summary: '**Fleet support** for a modern tanker fleet 🌊',
  description: 'Lead vetting readiness.\n\n- Attend vessels\n- Coach crews',
  requirements: 'Master or Chief Engineer licence.',
  applyUntil: '2026-11-30',
  createdAt: '2026-10-01T08:00:00.000Z',
  publishedAt: '2026-10-02T09:30:00.000Z',
  domain: 'shore',
  department: 'Technical',
  rank: 'Marine Superintendent',
  vesselTypes: [],
  experienceMinYears: 5,
  experienceMaxYears: null,
  joiningFrom: '2026-12-15',
  joiningUntil: null,
  salaryMin: 90000,
  salaryMax: 120000,
  salaryCurrency: 'USD',
  salaryPeriod: 'year',
  regions: [],
  certificateRequirements: [],
  visaRequirements: [],
  urgent: false,
  easyApply: true,
}

/** The JobPosting for a job that names a place (never null). */
function posting(job: JobListing, origin = ORIGIN) {
  const data = jobPostingJsonLd(job, origin)
  expect(data).not.toBeNull()
  return data!
}

/**
 * The schema.org JobPosting fields Google requires for a job rich result, and the shapes of the
 * optional ones this page sets.
 */
function expectValidJobPosting(data: Record<string, unknown>) {
  expect(data['@context']).toBe('https://schema.org')
  expect(data['@type']).toBe('JobPosting')
  expect(typeof data.title).toBe('string')
  expect((data.title as string).length).toBeGreaterThan(0)
  expect(typeof data.description).toBe('string')
  expect((data.description as string).length).toBeGreaterThan(0)
  expect(Number.isNaN(Date.parse(data.datePosted as string))).toBe(false)
  const organization = data.hiringOrganization as Record<string, unknown>
  expect(organization['@type']).toBe('Organization')
  expect(typeof organization.name).toBe('string')
  if (organization.sameAs) expect(String(organization.sameAs)).toMatch(/^https:\/\//)
  if (organization.logo) expect(String(organization.logo)).toMatch(/^https:\/\//)
  // Google: an on-site job needs jobLocation with an ISO addressCountry; a remote one needs the countries
  // applicants may work from (or an office jobLocation as well).
  if (data.jobLocation !== undefined) {
    const place = data.jobLocation as { '@type': string; address: Record<string, unknown> }
    expect(place['@type']).toBe('Place')
    expect(place.address['@type']).toBe('PostalAddress')
    expect(place.address.addressCountry).toMatch(/^[A-Z]{2}$/)
  }
  if (data.jobLocationType !== undefined) {
    expect(data.jobLocationType).toBe('TELECOMMUTE')
    if (data.jobLocation === undefined) {
      const countries = data.applicantLocationRequirements as Array<Record<string, unknown>>
      expect(countries.length).toBeGreaterThan(0)
      for (const country of countries) expect(country).toMatchObject({ '@type': 'Country', name: expect.any(String) })
    }
  } else {
    expect(data.jobLocation).toBeDefined()
  }
  if (data.validThrough) expect(String(data.validThrough)).toMatch(/^\d{4}-\d{2}-\d{2}T23:59:59Z$/)
  if (data.employmentType) expect(['FULL_TIME', 'PART_TIME', 'CONTRACTOR', 'TEMPORARY', 'INTERN', 'VOLUNTEER', 'PER_DIEM', 'OTHER']).toContain(data.employmentType)
  if (data.baseSalary) {
    const salary = data.baseSalary as { '@type': string; currency: string; value: Record<string, unknown> }
    expect(salary['@type']).toBe('MonetaryAmount')
    expect(salary.currency).toMatch(/^[A-Z]{3}$/)
    expect(salary.value['@type']).toBe('QuantitativeValue')
    expect(typeof (salary.value.value ?? salary.value.minValue)).toBe('number')
    if (salary.value.unitText) expect(['HOUR', 'DAY', 'WEEK', 'MONTH', 'YEAR']).toContain(salary.value.unitText)
  }
}

describe('JobPosting structured data (round H, H5)', () => {
  it('describes a shore job with salary range, office place, logo and Easy Apply', () => {
    const data = posting(base, ORIGIN)
    expectValidJobPosting(data)
    expect(data).toMatchObject({
      title: 'Marine Superintendent',
      datePosted: '2026-10-02T09:30:00.000Z',
      validThrough: '2026-11-30T23:59:59Z',
      employmentType: 'FULL_TIME',
      directApply: true,
      hiringOrganization: {
        name: 'Harbour Line Shipping',
        sameAs: `${ORIGIN}/organizations/harbour-line`,
        logo: `${ORIGIN}/api/public/company-logo/22222222-2222-4222-8222-222222222222?v=logo-abc123.webp`,
      },
      jobLocation: { '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: 'Mumbai', addressCountry: 'IN' } },
      baseSalary: { '@type': 'MonetaryAmount', currency: 'USD', value: { '@type': 'QuantitativeValue', minValue: 90000, maxValue: 120000, unitText: 'YEAR' } },
      url: `${ORIGIN}/jobs/${base.id}`,
    })
  })

  it('uses plain text for the description (no Markdown, emoji or raw line breaks inside a section)', () => {
    const { description } = posting(base, ORIGIN)
    expect(description).toBe('Fleet support for a modern tanker fleet\n\nLead vetting readiness. Attend vessels Coach crews\n\nMaster or Chief Engineer licence.')
  })

  it('lists a worldwide sea job as TEMPORARY at the employer\'s office, not as remote work (Google keeps TELECOMMUTE for remote jobs)', () => {
    const data = posting({ ...base, domain: 'sea', location: 'Worldwide', regions: ['Worldwide', 'Singapore', 'Middle East'], salaryMin: 250, salaryMax: null, salaryPeriod: 'day', easyApply: false, companyLogoPath: null, companySlug: null, companyId: null }, ORIGIN)
    expectValidJobPosting(data)
    expect(data.employmentType).toBe('TEMPORARY')
    expect(data.jobLocationType).toBeUndefined()
    expect(data.jobLocation).toEqual({ '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: 'Mumbai', addressCountry: 'IN' } })
    expect(data.baseSalary).toEqual({ '@type': 'MonetaryAmount', currency: 'USD', value: { '@type': 'QuantitativeValue', value: 250, unitText: 'DAY' } })
    expect(data.directApply).toBeUndefined()
    expect(data.hiringOrganization).toEqual({ '@type': 'Organization', name: 'Harbour Line Shipping' })

    // With no office to name, a worldwide job falls back to a remote role with country requirements from its regions.
    const noOffice = posting({ ...base, domain: 'sea', location: 'Worldwide', companyLocation: null, regions: ['Worldwide', 'Singapore', 'Middle East'] }, ORIGIN)
    expectValidJobPosting(noOffice)
    expect(noOffice.jobLocationType).toBe('TELECOMMUTE')
    expect(noOffice.applicantLocationRequirements).toEqual([{ '@type': 'Country', name: 'Singapore' }])
  })

  it('treats a remote job as TELECOMMUTE, falls back to the office when the job names no place, and leaves out absent salary', () => {
    const remote = posting({ ...base, location: 'Remote (India)', regions: ['India'], salaryMin: null, salaryMax: null }, ORIGIN)
    expectValidJobPosting(remote)
    expect(remote.jobLocationType).toBe('TELECOMMUTE')
    expect(remote.applicantLocationRequirements).toEqual([{ '@type': 'Country', name: 'India' }])
    expect(remote.baseSalary).toBeUndefined()

    const office = posting({ ...base, location: null }, ORIGIN)
    expectValidJobPosting(office)
    expect(office.jobLocation).toEqual({ '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: 'Mumbai', addressCountry: 'IN' } })

    // SEO round 1: with no place, office or country at all, the page sends no JobPosting (Google would reject it).
    expect(jobPostingJsonLd({ ...base, location: null, companyLocation: null, regions: [] }, ORIGIN)).toBeNull()
  })

  it('ends validThrough on the earlier of the apply-by date and the joining window', () => {
    expect(jobLastDay({ applyUntil: '2026-11-30', joiningFrom: '2026-11-10', joiningUntil: null })).toBe('2026-11-10')
    expect(jobLastDay({ applyUntil: null, joiningFrom: '2026-11-10', joiningUntil: '2026-11-20' })).toBe('2026-11-20')
    expect(jobLastDay({ applyUntil: null, joiningFrom: null, joiningUntil: null })).toBeNull()
    expect(posting({ ...base, applyUntil: null, joiningFrom: null }, ORIGIN).validThrough).toBeUndefined()
  })

  it('parses locations into a postal address', () => {
    expect(postalAddress('Dubai, UAE')).toEqual({ '@type': 'PostalAddress', addressLocality: 'Dubai', addressCountry: 'AE' })
    expect(postalAddress('Netherlands')).toEqual({ '@type': 'PostalAddress', addressCountry: 'NL' })
    expect(postalAddress('Delhi, Kochi, Chennai')).toEqual({ '@type': 'PostalAddress', addressLocality: 'Delhi, Kochi, Chennai', addressCountry: 'IN' })
    expect(postalAddress('Rotterdam')).toEqual({ '@type': 'PostalAddress', addressLocality: 'Rotterdam', addressCountry: 'NL' })
    expect(countryCode('greece')).toBe('GR')
    expect(countryCode('Middle East')).toBeNull()
  })
})

describe('job page metadata (round H, H5)', () => {
  it('is indexable with a canonical address and a plain description while open', () => {
    const metadata = jobMetadata(base, '2026-10-17')
    expect(metadata.title).toBe('Marine Superintendent at Harbour Line Shipping')
    expect(metadata.alternates?.canonical).toBe(`/jobs/${base.id}`)
    expect(metadata.description).toBe('Marine Superintendent job at Harbour Line Shipping, Mumbai, India. Salary $90,000–120,000/year. Joining 15 Dec 2026. Apply on Sea N Shore.')
    expect(metadata.robots).toBeUndefined()
  })

  it('carries noindex once the apply-by date or the joining window has passed', () => {
    expect(jobMetadata(base, '2026-12-01').robots).toEqual({ index: false, follow: true })
    expect(jobMetadata({ ...base, applyUntil: null, joiningFrom: '2026-10-01' }, '2026-10-17').robots).toEqual({ index: false, follow: true })
  })

  it('uses the Portrait share image as og:image for open jobs only (Round I, I1)', () => {
    const job = base
    const open = jobMetadata(job, '2026-10-17')
    expect(open.openGraph?.images).toEqual([expect.stringMatching(new RegExp(`^/api/jobs/${base.id}/og-image\\?v=[0-9a-z]+$`))])
    expect(open.twitter).toMatchObject({ card: 'summary_large_image' })
    const closed = jobMetadata(job, '2026-12-01')
    // A closed job shares the Sea N Shore image instead (SEO round 1: every indexable page has a share image).
    expect(closed.openGraph?.images).toEqual([{ url: '/brand/og-image.png', width: 1200, height: 630, alt: 'Sea N Shore' }])
    expect(closed.twitter).toMatchObject({ card: 'summary_large_image', images: ['/brand/og-image.png'] })
    expect(jobMetadata({ ...base }, '2026-10-17').openGraph?.images).toEqual(open.openGraph?.images)
    const edited = jobMetadata({ ...base, title: 'Chief Engineer' }, '2026-10-17')
    expect(edited.openGraph?.images).not.toEqual(open.openGraph?.images)
  })

  it('gives /jobs a canonical address, a share image and a description of at most 160 characters', () => {
    const metadata = jobsIndexMetadata()
    expect(metadata.alternates?.canonical).toBe('/jobs')
    expect(metadata.openGraph?.images).toEqual([{ url: '/brand/og-image.png', width: 1200, height: 630, alt: 'Sea N Shore' }])
    expect(String(metadata.description).length).toBeLessThanOrEqual(160)
  })

  it('accepts only UUID job ids', () => {
    expect(isJobId(base.id)).toBe(true)
    expect(isJobId('saved')).toBe(false)
    expect(isJobId(`${base.id}x`)).toBe(false)
  })
})

describe('job meta description (SEO round 1)', () => {
  const seaJob: JobListing = {
    ...base,
    title: 'Chief Officer – LNG fleet',
    rank: 'Chief Officer',
    domain: 'sea',
    location: 'Singapore',
    vesselTypes: ['LNG Carrier', 'Oil Tanker'],
    salaryMin: 9000,
    salaryMax: 11000,
    salaryPeriod: 'month',
    joiningFrom: '2027-01-15',
    joiningUntil: '2027-02-10',
  }

  it('reads role, vessel types, company, place, pay and joining dates', () => {
    expect(jobMetaDescription(seaJob)).toBe(
      'Chief Officer job on LNG Carrier / Oil Tanker at Harbour Line Shipping, Singapore. Salary $9,000–11,000/month. Joining 15 Jan 2027–10 Feb 2027.',
    )
  })

  it('leaves out what the job does not give', () => {
    expect(jobMetaDescription({ ...seaJob, vesselTypes: [], location: null, salaryMin: null, salaryMax: null, joiningUntil: null })).toBe(
      'Chief Officer job at Harbour Line Shipping. Joining 15 Jan 2027. Apply on Sea N Shore.',
    )
    expect(jobMetaDescription({ ...seaJob, rank: null, joiningFrom: null, joiningUntil: '2027-02-10', salaryCurrency: 'INR', salaryPeriod: 'year', salaryMin: 3_900_000, salaryMax: 5_000_000 })).toContain(
      'Salary ₹39–50 LPA. Joining by 10 Feb 2027.',
    )
  })

  it('says Urgent when there is room and uses the title when the job has no rank', () => {
    expect(jobMetaDescription({ ...base, rank: null, title: 'Port Captain', urgent: true })).toBe(
      'Urgent: Port Captain job at Harbour Line Shipping, Mumbai, India. Salary $90,000–120,000/year. Joining 15 Dec 2026. Apply on Sea N Shore.',
    )
  })

  it('stays within 160 characters, dropping the least useful facts first', () => {
    const long = { ...seaJob, urgent: true, companyName: 'Very Long Name Ship Management & Crewing Services Private Limited', location: 'Kakinada, Andhra Pradesh, India' }
    const text = jobMetaDescription(long)
    expect(text.length).toBeLessThanOrEqual(160)
    expect(text).toContain('Chief Officer job on LNG Carrier at Very Long Name Ship Management')
    expect(text).toContain('Salary $9,000–11,000/month.')
    expect(text).not.toContain('Apply on Sea N Shore')
    expect(text).not.toContain('Oil Tanker')

    const huge = jobMetaDescription({ ...long, rank: 'Chief Officer '.repeat(20).trim() })
    expect(huge.length).toBeLessThanOrEqual(160)
    expect(huge.endsWith('…')).toBe(true)
  })

  it('gives different jobs at the same company different descriptions', () => {
    expect(jobMetaDescription(seaJob)).not.toBe(jobMetaDescription({ ...seaJob, rank: 'Second Engineer' }))
  })

  it('removes Markdown and emoji from the facts', () => {
    expect(jobMetaDescription({ ...seaJob, rank: '**Chief Officer** 🚢', vesselTypes: ['LNG Carrier'] })).toMatch(/^Chief Officer job on LNG Carrier at/)
  })

  it('falls back to the summary when the job gives only a title', () => {
    expect(jobMetaDescription({ ...seaJob, vesselTypes: [], location: null, salaryMin: null, salaryMax: null, joiningFrom: null, joiningUntil: null }))
      .toBe('Fleet support for a modern tanker fleet')
  })
})

describe('JobPosting for Google Jobs (SEO round 1, 2a)', () => {
  it.each([
    ['Saudi Arabia / ARAMCO', { addressCountry: 'SA' }],
    ['Dubai - UAE', { addressLocality: 'Dubai', addressCountry: 'AE' }],
    ['Mumbai (Andheri)', { addressLocality: 'Mumbai', addressCountry: 'IN' }],
    ['Andheri East, Mumbai, India', { addressLocality: 'Andheri East, Mumbai', addressCountry: 'IN' }],
    ['Singapore', { addressCountry: 'SG' }],
    ['Kakinada | Andhra Pradesh | India', { addressLocality: 'Kakinada', addressCountry: 'IN' }],
    ['Piraeus, Greece', { addressLocality: 'Piraeus', addressCountry: 'GR' }],
    ['Houston, USA', { addressLocality: 'Houston', addressCountry: 'US' }],
    ['Jebel Ali', { addressLocality: 'Jebel Ali', addressCountry: 'AE' }],
    ['Kochi, IN', { addressLocality: 'Kochi', addressCountry: 'IN' }],
    ['The Netherlands', { addressCountry: 'NL' }],
  ])('reads a country from "%s"', (location, expected) => {
    expect(postalAddress(location)).toEqual({ '@type': 'PostalAddress', ...expected })
  })

  it('never sends a non-ISO country, and names none it cannot tell', () => {
    expect(postalAddress('Middle East')).toBeNull()
    expect(postalAddress('Some Unknown Town')).toBeNull()
    expect(postalAddress('Far East, Gulf region')).toBeNull()
    expect(countryCode('at')).toBeNull()
    expect(countryCode('IN')).toBe('IN')
    expect(cityCountryCode('ARAMCO')).toBe('SA')
    expect(postalAddress('ARAMCO')).toEqual({ '@type': 'PostalAddress', addressCountry: 'SA' })
  })

  it('uses the office when the job place has no country, and the regions for a remote job', () => {
    const unknownPlace = posting({ ...base, location: 'Middle East' })
    expect(unknownPlace.jobLocation).toEqual({ '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: 'Mumbai', addressCountry: 'IN' } })

    const remote = posting({ ...base, location: 'Remote', regions: ['UAE', 'Philippines', 'Gulf'] })
    expect(remote).toMatchObject({ jobLocationType: 'TELECOMMUTE', applicantLocationRequirements: [{ '@type': 'Country', name: 'United Arab Emirates' }, { '@type': 'Country', name: 'Philippines' }] })
    expect(remote.jobLocation).toBeUndefined()

    // A remote job with no country but an office: remote work tied to that office.
    const remoteOffice = posting({ ...base, location: 'Remote', regions: [] })
    expect(remoteOffice).toMatchObject({ jobLocationType: 'TELECOMMUTE', jobLocation: { '@type': 'Place', address: { addressCountry: 'IN' } } })
  })

  it('sends pay only with a valid currency and a positive amount', () => {
    expect(posting({ ...base, salaryCurrency: 'Rs.', salaryMin: 50000, salaryMax: 50000, salaryPeriod: 'month' }).baseSalary)
      .toEqual({ '@type': 'MonetaryAmount', currency: 'INR', value: { '@type': 'QuantitativeValue', value: 50000, unitText: 'MONTH' } })
    expect(posting({ ...base, salaryCurrency: null }).baseSalary).toMatchObject({ currency: 'USD' })
    expect(posting({ ...base, salaryCurrency: 'Peanuts' }).baseSalary).toBeUndefined()
    expect(posting({ ...base, salaryMin: 0, salaryMax: null }).baseSalary).toBeUndefined()
    expect(posting({ ...base, salaryMin: null, salaryMax: 8000 }).baseSalary).toMatchObject({ value: { value: 8000 } })
  })

  // Real-looking jobs as members post them; each must pass the checks Google's Rich Results test applies.
  const SAMPLES: Array<Partial<JobListing>> = [
    { domain: 'sea', title: 'Chief Officer', location: 'Saudi Arabia / ARAMCO', companyLocation: null, regions: [], salaryCurrency: 'USD', salaryMin: 9000, salaryMax: 11000, salaryPeriod: 'month' },
    { domain: 'sea', title: '2nd Engineer – LNG', location: 'Worldwide', companyLocation: 'Andheri East, Mumbai', salaryCurrency: '$', salaryMin: 8000, salaryMax: null },
    { domain: 'sea', title: 'AB – Offshore', location: 'Onboard', companyLocation: null, regions: ['India', 'Philippines'], applyUntil: null, joiningFrom: '2027-01-05' },
    { domain: 'shore', title: 'Crewing Executive', location: 'Kochi', companyLocation: 'Kochi, Kerala, India', salaryCurrency: 'INR', salaryMin: 400000, salaryMax: 600000, salaryPeriod: 'year' },
    { domain: 'shore', title: 'Technical Superintendent', location: 'Dubai - UAE', companyLocation: 'Dubai', salaryCurrency: 'AED', salaryMin: 25000, salaryMax: 30000, salaryPeriod: 'month' },
    { domain: 'shore', title: 'Marine Data Analyst', location: 'Remote (India)', companyLocation: null, regions: [] },
  ]
  it.each(SAMPLES.map((sample) => [sample.title!, sample] as const))('%s passes the Google Jobs checks', (_title, sample) => {
    const data = posting({ ...base, ...sample })
    expectValidJobPosting(data)
  })
})

describe('JobPosting office address (SEO round 1, 2b)', () => {
  const headOffice = { street: '12 Marine Drive', locality: 'Mumbai', region: 'Maharashtra', postalCode: '400001', country: 'IN' }

  it('gives a worldwide sea job the full head office address', () => {
    const data = posting({ ...base, domain: 'sea', location: 'Worldwide', companyAddress: headOffice })
    expectValidJobPosting(data)
    expect(data.jobLocation).toEqual({ '@type': 'Place', address: {
      '@type': 'PostalAddress', streetAddress: '12 Marine Drive', addressLocality: 'Mumbai', addressRegion: 'Maharashtra', postalCode: '400001', addressCountry: 'IN',
    } })
  })

  it('uses the office street and postal code for a job in the office town, and the job place elsewhere', () => {
    expect(posting({ ...base, location: 'Mumbai, India', companyAddress: headOffice }).jobLocation).toMatchObject({ address: { streetAddress: '12 Marine Drive', postalCode: '400001' } })
    expect(posting({ ...base, location: 'Chennai', companyAddress: headOffice }).jobLocation)
      .toEqual({ '@type': 'Place', address: { '@type': 'PostalAddress', addressLocality: 'Chennai', addressCountry: 'IN' } })
  })

  it('takes the country Sea N Shore set for the organization when its office text names none', () => {
    expect(officeAddress({ companyLocation: 'Andheri East', companyAddress: { country: 'IN' } }))
      .toEqual({ '@type': 'PostalAddress', addressLocality: 'Andheri East', addressCountry: 'IN' })
    expect(officeAddress({ companyLocation: 'Worldwide', companyAddress: { country: 'SG' } }))
      .toEqual({ '@type': 'PostalAddress', addressCountry: 'SG' })
    expect(officeAddress({ companyLocation: 'Andheri East', companyAddress: null })).toBeNull()
    // A free-text office in another country than the structured one does not lend its town.
    expect(officeAddress({ companyLocation: 'Dubai, UAE', companyAddress: { country: 'IN' } })).toEqual({ '@type': 'PostalAddress', addressCountry: 'IN' })
  })
})
