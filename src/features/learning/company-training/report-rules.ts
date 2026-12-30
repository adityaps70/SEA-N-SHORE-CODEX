import { csvDay, csvLines } from './training-csv'

/**
 * Company private training, the training report (owner, 29 Dec 2026): one page and a CSV across the organization's own
 * courses, its staff-only courses and the courses it bought seats for. Types, filters, wording and the CSV; no database
 * access here, so the filter component imports it too.
 */

/**
 * - 'not_started': a sharing staff member has not opened the course yet (progress, score and certificate empty), or has
 *   opened it (or been added to a class) without finishing a lesson (progress 0).
 * - 'not_in_class': a class (batch) course where a sharing staff member is in no class yet; nothing else is shown.
 * - 'not_sharing': the staff member does not share; nothing else is shown.
 */
export type ReportStatus = 'not_started' | 'not_in_class' | 'in_progress' | 'completed' | 'not_sharing'

export const REPORT_STATUSES: ReadonlyArray<{ id: ReportStatus; label: string }> = [
  { id: 'not_started', label: 'Not started' },
  { id: 'not_in_class', label: 'Not in a class yet' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'completed', label: 'Completed' },
  { id: 'not_sharing', label: 'Not sharing' },
]

export function reportStatusLabel(status: ReportStatus) {
  return REPORT_STATUSES.find((entry) => entry.id === status)!.label
}

/** Rows on one page of the report (the CSV has every row that matches the filters). */
export const REPORT_PAGE_SIZE = 100

export type ReportRow = {
  profileId: string
  name: string
  rank: string | null
  vessel: string | null
  courseId: string
  courseTitle: string
  /**
   * 'staff_only': the organization's staff-only course; 'seat': a course it bought seats for; 'included': one of Sea N
   * Shore's own courses it gave from its private training plan (owner, 30 Dec 2026).
   */
  courseKind: 'staff_only' | 'seat' | 'included'
  /** Always null until due dates arrive (Part 3). */
  dueDate: string | null
  status: ReportStatus
  /**
   * Null for "Not sharing" and "Not in a class yet" rows and for courses the member has not opened, as are the score,
   * completion and certificate fields.
   */
  progress: number | null
  bestQuizScore: number | null
  completedAt: string | null
  certificateNumber: string | null
  certificateExpiresAt: string | null
}

export type ReportFilters = {
  courseId: string | null
  status: ReportStatus | null
  vessel: string | null
  rank: string | null
}

export const NO_REPORT_FILTERS: ReportFilters = { courseId: null, status: null, vessel: null, rank: null }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type SearchValue = string | string[] | null | undefined

function first(value: SearchValue) {
  const raw = Array.isArray(value) ? value[0] : value
  const text = raw?.trim()
  return text ? text.slice(0, 80) : null
}

/** Filters from a query string (unknown or malformed values are ignored). */
export function reportFiltersFrom(params: { course?: SearchValue; status?: SearchValue; vessel?: SearchValue; rank?: SearchValue }): ReportFilters {
  const course = first(params.course)
  const status = first(params.status)
  return {
    courseId: course && UUID.test(course) ? course.toLowerCase() : null,
    status: REPORT_STATUSES.some((entry) => entry.id === status) ? (status as ReportStatus) : null,
    vessel: first(params.vessel),
    rank: first(params.rank),
  }
}

export function reportPageFrom(value: SearchValue) {
  const page = Number(first(value) ?? 1)
  return Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1
}

/** The query string for a set of filters (in a fixed order, empty filters left out). */
export function reportQuery(filters: ReportFilters, extra: Record<string, string | number | null> = {}) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(extra)) if (value !== null && value !== '') params.set(key, String(value))
  if (filters.courseId) params.set('course', filters.courseId)
  if (filters.status) params.set('status', filters.status)
  if (filters.vessel) params.set('vessel', filters.vessel)
  if (filters.rank) params.set('rank', filters.rank)
  return params.toString()
}

/** The report page of an organization with these filters (page 1 unless given). */
export function reportPageHref(slug: string, filters: ReportFilters, page = 1) {
  return `/organizations/${encodeURIComponent(slug)}/training?${reportQuery(filters, { view: 'report', page: page > 1 ? page : null })}`
}

/** The CSV download of an organization with these filters. */
export function reportCsvHref(companyId: string, filters: ReportFilters) {
  const query = reportQuery(filters)
  return `/api/organizations/${companyId}/training/report/export${query ? `?${query}` : ''}`
}

export const REPORT_CSV_HEADER = [
  'Staff',
  'Rank',
  'Vessel',
  'Course',
  'Due date',
  'Status',
  'Progress %',
  'Quiz score (best) %',
  'Completion date',
  'Certificate number',
  'Certificate expiry',
] as const

/** The small line under a course in the report. */
export function reportCourseKindLabel(kind: ReportRow['courseKind']) {
  if (kind === 'staff_only') return 'Staff only'
  if (kind === 'included') return 'Included in your plan'
  return 'Seat'
}

/** The report as CSV: exactly the report columns, in order, with a header row; cells are formula-safe. */
export function trainingReportCsv(rows: readonly ReportRow[]) {
  return csvLines(
    REPORT_CSV_HEADER,
    rows.map((row) => [
      row.name,
      row.rank,
      row.vessel,
      row.courseTitle,
      csvDay(row.dueDate),
      reportStatusLabel(row.status),
      row.progress,
      row.bestQuizScore,
      csvDay(row.completedAt),
      row.certificateNumber,
      csvDay(row.certificateExpiresAt),
    ]),
  )
}
