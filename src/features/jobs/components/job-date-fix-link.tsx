'use client'

import Link from 'next/link'
import type { MouseEvent } from 'react'
import { focusFormField } from '@/components/ui/form-issue-summary'
import { jobDateFieldAnchor, type JobClosingDateField } from '../job-lifecycle'

/**
 * Owner, 29 Dec 2026: "Change the joining date" / "Change the last date to apply" beside a live job that a date has
 * closed. It opens the job's edit form at that field (/hiring/jobs/<id>/edit#hiring-job-joiningFrom; the form focuses
 * it on arrival). On the edit page itself the field is already there, so the link focuses it straight away.
 */
export function JobDateFixLink({ jobId, field, label, className }: {
  jobId: string
  field: JobClosingDateField
  label: string
  className?: string
}) {
  const anchor = jobDateFieldAnchor(field)

  function focusOnThisPage(event: MouseEvent<HTMLAnchorElement>) {
    const input = document.getElementById(anchor)
    if (!input) return
    event.preventDefault()
    window.history.replaceState(window.history.state, '', `#${anchor}`)
    focusFormField(input)
  }

  return (
    <Link
      href={`/hiring/jobs/${jobId}/edit#${anchor}`}
      onClick={focusOnThisPage}
      className={className ?? 'inline-flex min-h-10 items-center rounded-xl border border-amber-200 bg-white px-4 text-sm font-bold text-amber-900 hover:bg-amber-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ocean-500'}
    >
      {label}
    </Link>
  )
}
