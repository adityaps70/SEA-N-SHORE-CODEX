import { describe, expect, it } from 'vitest'
import { hasIncidentFacts, INCIDENT_FACT_VALUE_MAX, incidentPlaceMonth, parseIncidentDate, parseIncidentFacts } from './incident-facts'

const LEM_VERBENA = [
  'Incident type: Engine room fire',
  'Date: 4 January 2025',
  'Place: Mobile, USA',
  'Ship type: Bulk carrier',
  'Result: No injuries',
  'Source: NTSB MIR-26-08',
]

describe('parseIncidentFacts (key facts as labelled requirement lines)', () => {
  it('reads every labelled line in the owner\'s format', () => {
    expect(parseIncidentFacts(LEM_VERBENA)).toEqual({
      incidentType: 'Engine room fire',
      date: { iso: '2025-01-04', label: '4 January 2025', month: 'January 2025', shortMonth: 'Jan 2025' },
      place: 'Mobile, USA',
      shipType: 'Bulk carrier',
      result: 'No injuries',
      source: 'NTSB MIR-26-08',
    })
  })

  it('reads the second incident, with a several-part ship type and result', () => {
    const facts = parseIncidentFacts([
      'Incident type: Collision',
      'Date: 19 July 2024',
      'Place: Houston, USA',
      'Ship type: Bulk carrier and towing vessel',
      'Result: 1 death, 2 injured',
      'Source: NTSB MIR-26-24',
    ])
    expect(facts.date?.month).toBe('July 2024')
    expect(facts.shipType).toBe('Bulk carrier and towing vessel')
    expect(facts.result).toBe('1 death, 2 injured')
  })

  it('matches labels case-insensitively but exactly', () => {
    expect(parseIncidentFacts(['INCIDENT TYPE: Grounding', 'ship TYPE:Tanker', 'Incident  type: Ignored duplicate'])).toEqual({ incidentType: 'Grounding', shipType: 'Tanker' })
    expect(parseIncidentFacts(['Incident: Grounding', 'Type: Fire', 'Ship: Tanker', 'Location: Mobile', 'Dated: 4 January 2025'])).toEqual({})
  })

  it('trims values and keeps the first line for a label', () => {
    expect(parseIncidentFacts(['  Place:    Mobile,   USA   ', 'Place: Houston, USA'])).toEqual({ place: 'Mobile, USA' })
  })

  it('ignores unknown lines and ordinary requirements', () => {
    expect(parseIncidentFacts(['Officer-level tanker experience', 'Watchkeeping: two years', 'Result: No injuries'])).toEqual({ result: 'No injuries' })
  })

  it('leaves out a missing or malformed line instead of failing', () => {
    expect(parseIncidentFacts(['Place:', 'Result:    ', 'Date: 2025-01-04', 'Date: January 4, 2025', 'Date: 31 February 2025', 'Date: 4 Jan 2025'])).toEqual({})
    expect(parseIncidentFacts(['Source: <b>NTSB</b>', `Place: ${'x'.repeat(INCIDENT_FACT_VALUE_MAX + 1)}`, 'Result: a\u0007b'])).toEqual({})
  })

  it('accepts a value of exactly the maximum length', () => {
    const value = 'x'.repeat(INCIDENT_FACT_VALUE_MAX)
    expect(parseIncidentFacts([`Place: ${value}`]).place).toBe(value)
  })

  it('accepts only an https source link', () => {
    expect(parseIncidentFacts(['Source link: https://www.ntsb.gov/investigations/Pages/DCA25FM010.aspx'])).toEqual({ sourceUrl: 'https://www.ntsb.gov/investigations/Pages/DCA25FM010.aspx' })
    for (const bad of ['http://www.ntsb.gov/report', 'javascript:alert(1)', 'ftp://example.com/x', 'https://user:pass@example.com/x', 'not a url', 'www.ntsb.gov/report']) {
      expect(parseIncidentFacts([`Source link: ${bad}`])).toEqual({})
    }
  })

  it('gives no facts for an empty, missing or odd list', () => {
    expect(parseIncidentFacts([])).toEqual({})
    expect(parseIncidentFacts(null)).toEqual({})
    expect(parseIncidentFacts(undefined)).toEqual({})
    expect(parseIncidentFacts([42, null, { place: 'x' }] as unknown[])).toEqual({})
    expect(parseIncidentFacts(['no colon here', ': no label'])).toEqual({})
  })
})

describe('parseIncidentDate', () => {
  it('reads "D Month YYYY" with any letter case in the month', () => {
    expect(parseIncidentDate('19 july 2024')).toEqual({ iso: '2024-07-19', label: '19 July 2024', month: 'July 2024', shortMonth: 'Jul 2024' })
    expect(parseIncidentDate('29 February 2024')?.iso).toBe('2024-02-29')
    expect(parseIncidentDate('29 February 2025')).toBeNull()
    expect(parseIncidentDate('0 March 2025')).toBeNull()
    expect(parseIncidentDate('04/01/2025')).toBeNull()
  })
})

describe('hasIncidentFacts and incidentPlaceMonth', () => {
  it('say whether to show the facts box and what the card line reads', () => {
    expect(hasIncidentFacts({})).toBe(false)
    expect(hasIncidentFacts(parseIncidentFacts(LEM_VERBENA))).toBe(true)
    // The owner's mockup: the first part of the place, then the short month.
    expect(incidentPlaceMonth(parseIncidentFacts(LEM_VERBENA))).toBe('Mobile, Jan 2025')
    expect(incidentPlaceMonth(parseIncidentFacts(['Place: Houston, USA', 'Date: 19 July 2024']))).toBe('Houston, Jul 2024')
    expect(incidentPlaceMonth(parseIncidentFacts(['Place: Mobile, USA']))).toBe('Mobile')
    expect(incidentPlaceMonth(parseIncidentFacts(['Place: Gulf of Mexico']))).toBe('Gulf of Mexico')
    expect(incidentPlaceMonth(parseIncidentFacts(['Date: 4 January 2025']))).toBe('Jan 2025')
    expect(incidentPlaceMonth({})).toBeNull()
  })
})
