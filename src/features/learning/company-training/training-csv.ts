/**
 * CSV helpers shared by the company training exports (the seat dashboard and the private training report). No
 * database access here, so client components may import the report wording that builds on it.
 */

/** One CSV cell: quoted when needed, and never a spreadsheet formula (cells starting with = + - @ get a leading '). */
export function csvCell(value: string | number | null) {
  if (value === null) return ''
  const text = String(value)
  // Spreadsheet formulas never run from an export.
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** The calendar day of an ISO timestamp (YYYY-MM-DD), or null. */
export function csvDay(value: string | null) {
  return value ? value.slice(0, 10) : null
}

/** Rows of cells as CSV text: CRLF line ends, a trailing line end. */
export function csvLines(header: readonly string[], rows: ReadonlyArray<ReadonlyArray<string | number | null>>) {
  const lines = [header.map(csvCell).join(',')]
  for (const row of rows) lines.push(row.map(csvCell).join(','))
  return `${lines.join('\r\n')}\r\n`
}
