/**
 * Incidents (owner, 26 Dec): an incident's key facts, written in Learning Studio as labelled lines in the course's
 * "Requirements" list (no migration). One fact per line, the label, a colon, then the value:
 *
 *   Incident type: Engine room fire
 *   Date: 4 January 2025
 *   Place: Mobile, USA
 *   Ship type: Bulk carrier
 *   Result: No injuries
 *   Source: NTSB MIR-26-08
 *   Source link: https://www.ntsb.gov/...      (optional, https only)
 *
 * Labels are matched case-insensitively and exactly. A missing or malformed line is simply not shown (never an error);
 * unknown lines are ignored; the first line for a label wins. Values are trimmed plain text of at most 200 characters.
 * Pure: no server or browser imports, so the website, the app API and the tests share it.
 */

export const INCIDENT_FACT_VALUE_MAX = 200

export type IncidentDate = {
  /** "2025-01-04" */
  iso: string
  /** "4 January 2025" */
  label: string
  /** "January 2025" */
  month: string
  /** "Jan 2025": what the small incident card shows. */
  shortMonth: string
}

export type IncidentFacts = {
  incidentType?: string
  date?: IncidentDate
  place?: string
  shipType?: string
  result?: string
  source?: string
  /** https only. */
  sourceUrl?: string
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'] as const

type TextKey = 'incidentType' | 'place' | 'shipType' | 'result' | 'source'
const LABELS: Record<string, TextKey | 'date' | 'sourceUrl'> = {
  'incident type': 'incidentType',
  date: 'date',
  place: 'place',
  'ship type': 'shipType',
  result: 'result',
  source: 'source',
  'source link': 'sourceUrl',
}

/** Trimmed, single-spaced plain text within the limit, or null. Control characters and markup make it malformed. */
function plainValue(raw: string): string | null {
  const value = raw.replace(/\s+/g, ' ').trim()
  if (!value || value.length > INCIDENT_FACT_VALUE_MAX) return null
  // Control characters make a value malformed.
  if (/[\u0000-\u001f\u007f<>]/.test(value)) return null
  return value
}

/** Strict "D Month YYYY" (a real calendar day; month name in full, any letter case). */
export function parseIncidentDate(raw: string): IncidentDate | null {
  const match = /^(\d{1,2}) ([A-Za-z]+) (\d{4})$/.exec(raw.trim())
  if (!match) return null
  const day = Number(match[1])
  const monthIndex = MONTHS.findIndex((name) => name.toLowerCase() === match[2]!.toLowerCase())
  const year = Number(match[3])
  if (monthIndex < 0 || day < 1 || year < 1800 || year > 2200) return null
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
  if (day > daysInMonth) return null
  const month = MONTHS[monthIndex]!
  return {
    iso: `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    label: `${day} ${month} ${year}`,
    month: `${month} ${year}`,
    shortMonth: `${month.slice(0, 3)} ${year}`,
  }
}

function httpsUrl(raw: string): string | null {
  const value = plainValue(raw)
  if (!value || /\s/.test(value)) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null
    return url.toString()
  } catch {
    return null
  }
}

/** The key facts in an incident's requirements lines. Never throws; an empty or missing list gives {}. */
export function parseIncidentFacts(lines: readonly unknown[] | null | undefined): IncidentFacts {
  const facts: IncidentFacts = {}
  if (!Array.isArray(lines)) return facts
  for (const line of lines) {
    if (typeof line !== 'string') continue
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = LABELS[line.slice(0, colon).replace(/\s+/g, ' ').trim().toLowerCase()]
    if (!key || facts[key] !== undefined) continue
    const raw = line.slice(colon + 1)
    if (key === 'date') {
      const value = plainValue(raw)
      const date = value ? parseIncidentDate(value) : null
      if (date) facts.date = date
    } else if (key === 'sourceUrl') {
      const url = httpsUrl(raw)
      if (url) facts.sourceUrl = url
    } else {
      const value = plainValue(raw)
      if (value) facts[key] = value
    }
  }
  return facts
}

/** Whether there is anything for the key facts box (no box when there is nothing to show). */
export function hasIncidentFacts(facts: IncidentFacts) {
  return Object.values(facts).some((value) => value !== undefined)
}

/**
 * The small card's line (owner's mockup, 26 Dec): the first part of the place before a comma, then the short month,
 * "Houston, Jul 2024". Either part alone when the other is missing; null when both are (the card leaves the line out).
 */
export function incidentPlaceMonth(facts: Pick<IncidentFacts, 'place' | 'date'>) {
  const place = facts.place?.split(',')[0]?.trim() || null
  const parts = [place, facts.date?.shortMonth].filter((part): part is string => Boolean(part))
  return parts.length ? parts.join(', ') : null
}
