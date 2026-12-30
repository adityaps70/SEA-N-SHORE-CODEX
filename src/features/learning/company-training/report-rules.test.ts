import { describe, expect, it } from 'vitest'
import {
  NO_REPORT_FILTERS,
  REPORT_CSV_HEADER,
  REPORT_STATUSES,
  reportStatusLabel,
  reportCsvHref,
  reportFiltersFrom,
  reportPageFrom,
  reportPageHref,
  trainingReportCsv,
  type ReportRow,
} from './report-rules'

const COURSE = '33333333-3333-4333-8333-333333333333'
const COMPANY = '22222222-2222-4222-8222-222222222222'

const row: ReportRow = {
  profileId: 'p1', name: 'Placeholder Crew, Senior', rank: 'Master', vessel: 'MV "Placeholder"',
  courseId: COURSE, courseTitle: 'Placeholder Bridge Procedures', courseKind: 'staff_only', dueDate: null,
  status: 'completed', progress: 100, bestQuizScore: 90, completedAt: '2026-11-20T06:00:00.000Z',
  certificateNumber: 'SNS-2026-ABCDEF123456', certificateExpiresAt: '2028-11-20T06:00:00.000Z',
}

describe('training report CSV', () => {
  it('has exactly the report columns, in order, with a header row', () => {
    expect(REPORT_CSV_HEADER).toEqual([
      'Staff', 'Rank', 'Vessel', 'Course', 'Due date', 'Status', 'Progress %', 'Quiz score (best) %', 'Completion date', 'Certificate number', 'Certificate expiry',
    ])
    const csv = trainingReportCsv([row])
    expect(csv.endsWith('\r\n')).toBe(true)
    const [header, line, extra] = csv.split('\r\n')
    expect(header).toBe('Staff,Rank,Vessel,Course,Due date,Status,Progress %,Quiz score (best) %,Completion date,Certificate number,Certificate expiry')
    expect(line).toBe('"Placeholder Crew, Senior",Master,"MV ""Placeholder""",Placeholder Bridge Procedures,,Completed,100,90,2026-11-20,SNS-2026-ABCDEF123456,2028-11-20')
    expect(extra).toBe('')
    expect(trainingReportCsv([])).toBe(`${REPORT_CSV_HEADER.join(',')}\r\n`)
  })

  it('stops cells that start with = + - @ from running as formulas', () => {
    const csv = trainingReportCsv([
      { ...row, name: '=HYPERLINK("https://example.test")', rank: '+Master', vessel: '-MV One', courseTitle: '@Course' },
    ])
    const line = csv.split('\r\n')[1]!
    expect(line.startsWith(`"'=HYPERLINK(""https://example.test"")",'+Master,'-MV One,'@Course,`)).toBe(true)
  })

  it('writes "Not sharing" rows with empty progress, score, completion and certificate', () => {
    const csv = trainingReportCsv([{ ...row, status: 'not_sharing', progress: null, bestQuizScore: null, completedAt: null, certificateNumber: null, certificateExpiresAt: null }])
    expect(csv.split('\r\n')[1]).toBe('"Placeholder Crew, Senior",Master,"MV ""Placeholder""",Placeholder Bridge Procedures,,Not sharing,,,,,')
  })
})

describe('training report statuses', () => {
  it('has a label for each status, in the order of the filter and the counts', () => {
    expect(REPORT_STATUSES).toEqual([
      { id: 'not_started', label: 'Not started' },
      { id: 'not_in_class', label: 'Not in a class yet' },
      { id: 'in_progress', label: 'In progress' },
      { id: 'completed', label: 'Completed' },
      { id: 'not_sharing', label: 'Not sharing' },
    ])
    expect(reportStatusLabel('not_in_class')).toBe('Not in a class yet')
    expect(reportStatusLabel('not_started')).toBe('Not started')
  })

  it('writes "Not started" (not opened) and "Not in a class yet" rows with empty progress, score, completion and certificate', () => {
    const empty = { progress: null, bestQuizScore: null, completedAt: null, certificateNumber: null, certificateExpiresAt: null }
    const lines = trainingReportCsv([{ ...row, ...empty, status: 'not_started' }, { ...row, ...empty, status: 'not_in_class' }]).split('\r\n')
    expect(lines[1]).toBe('"Placeholder Crew, Senior",Master,"MV ""Placeholder""",Placeholder Bridge Procedures,,Not started,,,,,')
    expect(lines[2]).toBe('"Placeholder Crew, Senior",Master,"MV ""Placeholder""",Placeholder Bridge Procedures,,Not in a class yet,,,,,')
  })
})

describe('training report filters', () => {
  it('reads known filters from the query string and ignores the rest', () => {
    expect(reportFiltersFrom({ course: COURSE.toUpperCase(), status: 'not_sharing', vessel: '  MV Placeholder One ', rank: ['Master', 'Bosun'] }))
      .toEqual({ courseId: COURSE, status: 'not_sharing', vessel: 'MV Placeholder One', rank: 'Master' })
    expect(reportFiltersFrom({ course: 'not-a-course', status: 'everything', vessel: '', rank: undefined })).toEqual(NO_REPORT_FILTERS)
    expect(reportFiltersFrom({ status: 'not_in_class' })).toEqual({ ...NO_REPORT_FILTERS, status: 'not_in_class' })
    expect(reportFiltersFrom({ status: 'not_started' })).toEqual({ ...NO_REPORT_FILTERS, status: 'not_started' })
    expect(reportPageFrom('3')).toBe(3)
    expect(reportPageFrom(['0'])).toBe(1)
    expect(reportPageFrom('two')).toBe(1)
  })

  it('builds the page and download links with the filters', () => {
    const filters = { courseId: COURSE, status: 'in_progress' as const, vessel: 'MV Placeholder & One', rank: null }
    expect(reportPageHref('placeholder-marine', filters)).toBe(`/organizations/placeholder-marine/training?view=report&course=${COURSE}&status=in_progress&vessel=MV+Placeholder+%26+One`)
    expect(reportPageHref('placeholder-marine', NO_REPORT_FILTERS, 2)).toBe('/organizations/placeholder-marine/training?view=report&page=2')
    expect(reportCsvHref(COMPANY, filters)).toBe(`/api/organizations/${COMPANY}/training/report/export?course=${COURSE}&status=in_progress&vessel=MV+Placeholder+%26+One`)
    expect(reportCsvHref(COMPANY, NO_REPORT_FILTERS)).toBe(`/api/organizations/${COMPANY}/training/report/export`)
  })
})
