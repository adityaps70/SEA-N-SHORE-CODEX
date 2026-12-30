import { parseCsv } from '../quiz-csv'
import type { CsvInviteOutcome } from './crew-repository'
import { staffLimitMessage } from './crew-rules'

/**
 * Company private training, part 3b: add staff from a CSV file. Columns are email, rank and vessel, in that order when
 * the file has no header row; a header row (any order, any letter case) is recognised by its "email" column. Each row
 * is checked on its own and gets one plain error at most; nothing is sent while the list is only previewed. Pure: no
 * database access, so the checks are the same on preview and on send.
 */

export const CREW_CSV_MAX_ROWS = 500
/** Characters of CSV text accepted (about 500 rows of the longest allowed cells, with room to spare). */
export const CREW_CSV_MAX_CHARS = 300_000
export const CREW_CSV_TAG_MAX = 80

export type CrewCsvRecord = {
  /** The row's line in the file, counting a header row, so it matches the row number in a spreadsheet. */
  row: number
  /** Lower-case, trimmed; may be invalid (checked by checkCrewCsvRows). */
  email: string
  rank: string | null
  vessel: string | null
}

export type CrewCsvRowError = 'invalid_email' | 'duplicate_in_file' | 'already_staff' | 'already_invited' | 'rank_too_long' | 'vessel_too_long'

export type CrewCsvCheckedRow = CrewCsvRecord & { error: CrewCsvRowError | null; duplicateOf?: number }

export type CrewCsvParseResult = { ok: true; records: CrewCsvRecord[]; header: boolean } | { ok: false; error: string }

const HEADER_NAMES: Record<'email' | 'rank' | 'vessel', readonly string[]> = {
  email: ['email', 'e-mail', 'email address', 'e-mail address'],
  rank: ['rank'],
  vessel: ['vessel', 'vessel name', 'ship'],
}

function headerKey(cell: string) {
  const name = cell.trim().toLowerCase().replace(/\s+/g, ' ')
  for (const key of ['email', 'rank', 'vessel'] as const) if (HEADER_NAMES[key].includes(name)) return key
  return null
}

/** Same address check as the paste box (crew-rules parseInviteEmails), for one cell. */
export function normaliseCrewEmail(raw: string) {
  return raw.trim().replace(/^<|>$/g, '').trim().toLowerCase()
}

export function isCrewEmail(email: string) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

/** Trims and folds spaces, as the vessel and rank fields do; empty means none. */
function tag(raw: string | undefined) {
  const value = String(raw ?? '').trim().replace(/\s+/g, ' ')
  return value || null
}

export function crewCsvTooManyRowsMessage(rows: number) {
  return `This file has ${rows} rows. Add up to ${CREW_CSV_MAX_ROWS} people at a time: split the file and import the rest separately.`
}

/** Reads the file into rows. Refuses an empty file, a header without an email column, and more than 500 rows. */
export function parseCrewCsv(text: string): CrewCsvParseResult {
  if (text.length > CREW_CSV_MAX_CHARS) return { ok: false, error: `This file is too large. Add up to ${CREW_CSV_MAX_ROWS} people at a time, one per row.` }
  const lines = parseCsv(text)
  if (!lines.length) return { ok: false, error: 'The file has no rows. Add one person per row: email, rank, vessel.' }
  const first = lines[0]!.map(headerKey)
  const header = first.includes('email')
  if (!header && (first.includes('rank') || first.includes('vessel'))) {
    return { ok: false, error: 'The header row needs an email column. Name the columns email, rank and vessel.' }
  }
  const column = header
    ? { email: first.indexOf('email'), rank: first.indexOf('rank'), vessel: first.indexOf('vessel') }
    : { email: 0, rank: 1, vessel: 2 }
  const data = header ? lines.slice(1) : lines
  if (!data.length) return { ok: false, error: 'The file has a header row but no people. Add one person per row under it.' }
  if (data.length > CREW_CSV_MAX_ROWS) return { ok: false, error: crewCsvTooManyRowsMessage(data.length) }
  const offset = header ? 2 : 1
  return {
    ok: true,
    header,
    records: data.map((cells, index) => ({
      row: index + offset,
      email: normaliseCrewEmail(cells[column.email] ?? ''),
      rank: column.rank >= 0 ? tag(cells[column.rank]) : null,
      vessel: column.vessel >= 0 ? tag(cells[column.vessel]) : null,
    })),
  }
}

/**
 * One error per row, the first that applies: invalid email, duplicate of an earlier row, rank or vessel too long,
 * already on the staff list (active), already invited (pending).
 */
export function checkCrewCsvRows(records: CrewCsvRecord[], known: { staff: ReadonlySet<string>; invited: ReadonlySet<string> }): CrewCsvCheckedRow[] {
  const seen = new Map<string, number>()
  return records.map((record) => {
    if (!isCrewEmail(record.email)) return { ...record, error: 'invalid_email' }
    const earlier = seen.get(record.email)
    if (earlier !== undefined) return { ...record, error: 'duplicate_in_file', duplicateOf: earlier }
    seen.set(record.email, record.row)
    if (record.rank && record.rank.length > CREW_CSV_TAG_MAX) return { ...record, error: 'rank_too_long' }
    if (record.vessel && record.vessel.length > CREW_CSV_TAG_MAX) return { ...record, error: 'vessel_too_long' }
    if (known.staff.has(record.email)) return { ...record, error: 'already_staff' }
    if (known.invited.has(record.email)) return { ...record, error: 'already_invited' }
    return { ...record, error: null }
  })
}

export function crewCsvRowErrorMessage(row: Pick<CrewCsvCheckedRow, 'error' | 'duplicateOf'>) {
  switch (row.error) {
    case null:
      return null
    case 'invalid_email':
      return 'Not a valid email address'
    case 'duplicate_in_file':
      return row.duplicateOf ? `Same email as row ${row.duplicateOf} in this file` : 'Same email as an earlier row in this file'
    case 'already_staff':
      return 'Already on your staff list'
    case 'already_invited':
      return 'Already invited and waiting for an answer'
    case 'rank_too_long':
      return `Rank is longer than ${CREW_CSV_TAG_MAX} characters`
    case 'vessel_too_long':
      return `Vessel is longer than ${CREW_CSV_TAG_MAX} characters`
  }
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`
}

/** The plain-words answer after sending: how many were sent, how many are left and why, and what was skipped. */
export function crewCsvSendResult(outcome: CsvInviteOutcome, rowsWithErrors: number): { ok: true; message: string } | { ok: false; error: string } {
  const why = outcome.stoppedBy === 'staff_limit' && outcome.limit
    ? staffLimitMessage(outcome.limit)
    : outcome.stoppedBy === 'daily_limit' && outcome.limit
      ? `Your organization can send ${outcome.limit} invitations in 24 hours. Import the same file again tomorrow: people already invited are skipped.`
      : null
  const skipped = outcome.alreadyInCrew + outcome.alreadyInvited
  const parts = [
    outcome.invited ? `Sent ${plural(outcome.invited, 'invitation', 'invitations')}. Each person gets an email to accept.` : 'No invitations were sent.',
    outcome.left ? `${plural(outcome.left, 'person is', 'people are')} left to invite. ${why ?? ''}`.trim() : null,
    skipped ? `${plural(skipped, 'person was', 'people were')} already on your staff list or invited.` : null,
    rowsWithErrors ? `${plural(rowsWithErrors, 'row was', 'rows were')} skipped because of a problem.` : null,
  ].filter(Boolean)
  return outcome.invited ? { ok: true, message: parts.join(' ') } : { ok: false, error: parts.join(' ') }
}
