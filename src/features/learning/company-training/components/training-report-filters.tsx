'use client'

import { useId } from 'react'
import { useRouter } from 'next/navigation'
import { NO_REPORT_FILTERS, REPORT_STATUSES, reportPageHref, type ReportFilters, type ReportStatus } from '../report-rules'

type Props = {
  slug: string
  filters: ReportFilters
  options: { courses: Array<{ id: string; title: string }>; vessels: string[]; ranks: string[] }
}

const selectClass = 'min-h-11 w-full rounded-xl border border-mist-200 bg-white px-3 text-sm font-semibold text-navy-950 focus:border-ocean-400 focus:outline-none focus:ring-2 focus:ring-ocean-100'

/**
 * Filters of the training report: course, status, vessel and rank. Each change opens the report's first page with the
 * new filters in the address, so a filtered view can be shared and the CSV link follows it.
 */
export function TrainingReportFilters({ slug, filters, options }: Props) {
  const router = useRouter()
  const id = useId()
  const active = Boolean(filters.courseId || filters.status || filters.vessel || filters.rank)

  function change(next: Partial<ReportFilters>) {
    router.push(reportPageHref(slug, { ...filters, ...next }), { scroll: false })
  }

  // A filter value no longer offered (a course taken down, a vessel renamed) stays selectable so it can be cleared.
  const vessels = filters.vessel && !options.vessels.includes(filters.vessel) ? [filters.vessel, ...options.vessels] : options.vessels
  const ranks = filters.rank && !options.ranks.includes(filters.rank) ? [filters.rank, ...options.ranks] : options.ranks
  const courses = filters.courseId && !options.courses.some((course) => course.id === filters.courseId)
    ? [{ id: filters.courseId, title: 'Course no longer in the report' }, ...options.courses]
    : options.courses

  return (
    <div role="search" aria-label="Filter the training report" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[repeat(4,minmax(0,1fr))_auto] xl:items-end">
      <label htmlFor={`${id}-course`} className="grid gap-1 text-xs font-bold text-muted">
        Course
        <select id={`${id}-course`} className={selectClass} value={filters.courseId ?? ''} onChange={(event) => change({ courseId: event.target.value || null })}>
          <option value="">All courses</option>
          {courses.map((course) => <option key={course.id} value={course.id}>{course.title}</option>)}
        </select>
      </label>
      <label htmlFor={`${id}-status`} className="grid gap-1 text-xs font-bold text-muted">
        Status
        <select id={`${id}-status`} className={selectClass} value={filters.status ?? ''} onChange={(event) => change({ status: (event.target.value || null) as ReportStatus | null })}>
          <option value="">Any status</option>
          {REPORT_STATUSES.map((status) => <option key={status.id} value={status.id}>{status.label}</option>)}
        </select>
      </label>
      <label htmlFor={`${id}-vessel`} className="grid gap-1 text-xs font-bold text-muted">
        Vessel
        <select id={`${id}-vessel`} className={selectClass} value={filters.vessel ?? ''} onChange={(event) => change({ vessel: event.target.value || null })}>
          <option value="">All vessels</option>
          {vessels.map((vessel) => <option key={vessel} value={vessel}>{vessel}</option>)}
        </select>
      </label>
      <label htmlFor={`${id}-rank`} className="grid gap-1 text-xs font-bold text-muted">
        Rank
        <select id={`${id}-rank`} className={selectClass} value={filters.rank ?? ''} onChange={(event) => change({ rank: event.target.value || null })}>
          <option value="">All ranks</option>
          {ranks.map((rank) => <option key={rank} value={rank}>{rank}</option>)}
        </select>
      </label>
      {active ? (
        <button
          type="button"
          onClick={() => router.push(reportPageHref(slug, NO_REPORT_FILTERS), { scroll: false })}
          className="inline-flex min-h-11 items-center justify-center rounded-xl border border-mist-200 bg-white px-4 text-sm font-bold text-navy-950 transition hover:border-ocean-300 hover:bg-ocean-50"
        >
          Clear filters
        </button>
      ) : null}
    </div>
  )
}
