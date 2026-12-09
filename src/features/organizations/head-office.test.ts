import { describe, expect, it } from 'vitest'
import { formatHeadOffice, parseHeadOffice } from './head-office'

describe('head office address (SEO round 1, 2b)', () => {
  it('keeps only tidy text parts and an ISO country', () => {
    expect(parseHeadOffice({ street: ' 12  Marine Drive ', locality: 'Mumbai', region: '', postalCode: 400001, country: 'IN', extra: 'x' }))
      .toEqual({ street: '12 Marine Drive', locality: 'Mumbai', country: 'IN' })
    expect(parseHeadOffice({ country: 'India' })).toBeNull()
    expect(parseHeadOffice({ street: 'x'.repeat(201) })).toBeNull()
    expect(parseHeadOffice(null)).toBeNull()
    expect(parseHeadOffice(['IN'])).toBeNull()
  })

  it('reads as one line on the organization page', () => {
    expect(formatHeadOffice({ street: '12 Marine Drive', locality: 'Mumbai', region: 'Maharashtra', postalCode: '400001', country: 'IN' }))
      .toBe('12 Marine Drive, Mumbai, Maharashtra 400001, India')
    expect(formatHeadOffice({ locality: 'Singapore', postalCode: '018989' })).toBe('Singapore, 018989')
    expect(formatHeadOffice(null)).toBeNull()
  })
})
