import { Clock3, LockKeyhole, Users } from 'lucide-react'
import {
  courseAudienceBadgeLabel,
  PUBLIC_REVIEW_WAITING,
  type CourseAudience,
} from '../company-training/private-training-rules'

/**
 * Private training 3c (owner, 29 Dec 2026): who an organization course is for, on every course in the Studio list.
 * Nothing for courses whose audience was never set (personal courses, organizations without private training).
 */
export function CourseAudienceBadge({ audience, publicReviewRequested = false }: { audience: CourseAudience | null | undefined; publicReviewRequested?: boolean }) {
  const label = courseAudienceBadgeLabel(audience ?? null)
  if (!label) return null
  const staff = audience === 'staff'
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span
        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-bold ${
          staff ? 'border-mist-200 bg-navy-50 text-navy-900' : 'border-teal-100 bg-teal-50 text-teal-800'
        }`}
      >
        {staff ? <LockKeyhole aria-hidden="true" className="size-3.5" /> : <Users aria-hidden="true" className="size-3.5" />}
        {label}
      </span>
      {staff && publicReviewRequested ? (
        <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-bold text-sky-900">
          <Clock3 aria-hidden="true" className="size-3.5" /> {PUBLIC_REVIEW_WAITING}
        </span>
      ) : null}
    </span>
  )
}
