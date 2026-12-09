import { describe, expect, it } from 'vitest'
import { organizationAddress, organizationJsonLd, organizationMetadata } from './organization-seo'

const organization = {
  id: '55555555-5555-4555-8555-555555555555',
  slug: 'example-ship-management',
  name: 'Example Ship Management',
  logoPath: 'organizations/5555/logo-abcdef.png',
  website: 'https://example.com/',
  description: 'Ship manager for **tankers** and bulk carriers.\nCrewing offices in two ports.',
  tagline: 'Tanker and bulk ship management',
  officeLocations: ['Mumbai, Maharashtra, India', 'Singapore'],
}

/** Round H (H5): organization page search data. */
describe('organization search metadata', () => {
  it('gives the page a canonical address without the tab query and a plain description', () => {
    const metadata = organizationMetadata(organization)
    expect(metadata.title).toBe('Example Ship Management')
    expect(metadata.alternates).toEqual({ canonical: '/organizations/example-ship-management' })
    expect(metadata.description).toBe('Ship manager for tankers and bulk carriers. Crewing offices in two ports.')
    // SEO round 1: link previews and search show the Sea N Shore share image (company covers need sign-in).
    expect(metadata.openGraph?.images).toEqual([{ url: '/brand/og-image.png', width: 1200, height: 630, alt: 'Sea N Shore' }])
    expect(metadata.twitter).toMatchObject({ card: 'summary_large_image' })
  })

  it('builds Organization data with an absolute logo, the website as sameAs and the head office', () => {
    expect(organizationJsonLd(organization, 'https://seanshore.in')).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'Example Ship Management',
      url: 'https://seanshore.in/organizations/example-ship-management',
      logo: 'https://seanshore.in/api/company-logo/55555555-5555-4555-8555-555555555555?v=logo-abcdef.png',
      sameAs: ['https://example.com/'],
      address: { '@type': 'PostalAddress', addressLocality: 'Mumbai', addressCountry: 'India' },
      description: 'Ship manager for tankers and bulk carriers. Crewing offices in two ports.',
    })
  })

  it('leaves out what the organization has not filled in', () => {
    const data = organizationJsonLd({ ...organization, logoPath: null, website: 'not a url', description: null, tagline: null, officeLocations: [] }, 'https://seanshore.in')
    expect(data).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'Example Ship Management',
      url: 'https://seanshore.in/organizations/example-ship-management',
    })
    expect(organizationAddress('Singapore')).toEqual({ '@type': 'PostalAddress', addressLocality: 'Singapore' })
  })

  it('uses the head office address when the organization filled it in (SEO round 1, 2b)', () => {
    const data = organizationJsonLd({ ...organization, details: { headOffice: { street: '12 Marine Drive', locality: 'Mumbai', postalCode: '400001', country: 'IN' } } }, 'https://seanshore.example')
    expect(data.address).toEqual({ '@type': 'PostalAddress', streetAddress: '12 Marine Drive', addressLocality: 'Mumbai', postalCode: '400001', addressCountry: 'IN' })
  })
})
