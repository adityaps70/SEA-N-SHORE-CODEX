import Link from 'next/link'
import { ArrowRight, Building2, CalendarDays, Check, EyeOff, Lock, ShieldCheck } from 'lucide-react'
import type { MemberInvitation, MemberSharing } from '../crew-repository'
import { consentWording } from '../crew-rules'
import { PRIVATE_TRAINING_CONSENT_VERSION, STAFF_CLASS_WAITING } from '../private-training-rules'
import type { StaffCourseClass, StaffTraining } from '../staff-courses-repository'
import { AcceptStaffConsentButton, StartStaffCourseButton } from './staff-course-controls'
import { StopSharingButton } from './training-controls'

/**
 * D3, My Learning: open crew training invitations, and the companies the member shares assigned-course progress with
 * (with "Stop sharing"). Shown only when there is something to show.
 */
export function CompanyTrainingCard({ invitations, sharing, training = [] }: { invitations: MemberInvitation[]; sharing: MemberSharing[]; training?: StaffTraining[] }) {
  const active = sharing.filter((entry) => entry.status === 'active')
  const stopped = sharing.filter((entry) => entry.status === 'withdrawn')
  if (!invitations.length && !active.length && !stopped.length && !training.length) return null
  return (
    <section aria-labelledby="company-training-heading" className="mt-5 rounded-[1.4rem] border border-mist-100 bg-white p-5 shadow-[var(--shadow-card)] max-md:mx-4 max-md:mt-3 max-md:p-4">
      <h2 id="company-training-heading" className="flex items-center gap-2 text-base font-bold text-navy-950">
        <Building2 aria-hidden="true" className="size-4 text-ocean-700" /> Crew training
      </h2>
      {invitations.length ? (
        <ul className="mt-3 grid gap-2">
          {invitations.map((invitation) => (
            <li key={invitation.id}>
              <Link
                href={`/learn/company-invitations/${invitation.id}`}
                className="flex min-h-12 items-center justify-between gap-3 rounded-xl border border-ocean-200 bg-ocean-50 px-4 py-2.5 text-sm transition hover:bg-ocean-100"
              >
                <span className="min-w-0">
                  <span className="block font-bold text-navy-950">{invitation.companyName} invited you to its crew training</span>
                  <span className="block text-xs text-navy-900">Review what it would see, then accept or decline</span>
                </span>
                <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-ocean-700" />
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {active.length || stopped.length ? (
        <ul className="mt-3 divide-y divide-mist-100">
          {[...active, ...stopped].map((entry) => (
            <li key={entry.companyId} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
              <span className="min-w-0 text-sm">
                <span className="block font-semibold text-navy-950">{entry.companyName}</span>
                <span className="block text-xs text-muted">
                  {entry.status === 'active'
                    ? 'Sees your progress, quiz scores and certificates for its courses, and nothing else'
                    : 'Not sharing. It sees "Not sharing" instead of your progress.'}
                </span>
              </span>
              {entry.status === 'active' ? <StopSharingButton companyId={entry.companyId} companyName={entry.companyName} /> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {training.map((entry) => <StaffTrainingBlock key={entry.companyId} entry={entry} />)}
    </section>
  )
}

/** Private training: one organization's staff-only courses (closed, waiting for consent v2, or the course list). */
function StaffTrainingBlock({ entry }: { entry: StaffTraining }) {
  const headingId = `staff-training-${entry.companyId}`
  return (
    <div role="group" aria-labelledby={headingId} className="mt-4 rounded-xl border border-mist-100 p-4">
      <h3 id={headingId} className="text-sm font-bold text-navy-950">Staff courses from {entry.companyName}</h3>
      {!entry.open ? (
        <p className="mt-2 flex items-center gap-2 text-sm text-muted"><Lock aria-hidden="true" className="size-4" /> This training is closed.</p>
      ) : entry.needsNewConsent ? (
        entry.canAcceptNewConsent ? <NewConsent companyId={entry.companyId} companyName={entry.companyName} /> : (
          <p className="mt-2 text-sm text-muted">To open these courses, ask {entry.companyName} to invite you again.</p>
        )
      ) : (
        <ul className="mt-2 divide-y divide-mist-100">
          {entry.courses.map((course) => (
            <li key={course.courseId} className="flex flex-wrap items-center justify-between gap-3 py-2">
              <span className="min-w-0 text-sm">
                <span className="block font-semibold text-navy-950">{course.title}</span>
                {course.batch ? (
                  <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted">
                    <CalendarDays aria-hidden="true" className="size-3.5 shrink-0" />
                    Class: {course.batch.title} · {staffClassDates(course.batch)}
                  </span>
                ) : null}
              </span>
              {course.state === 'not_started' && course.batchMode === 'batches'
                ? <span className="text-sm text-muted">{STAFF_CLASS_WAITING}</span>
                : course.state === 'not_started'
                ? <StartStaffCourseButton courseId={course.courseId} label="Start" />
                : (
                  <Link href={`/learn/courses/${course.slug}/learn`} className="inline-flex min-h-10 items-center gap-1 rounded-xl px-3 text-sm font-bold text-ocean-700 hover:bg-ocean-50">
                    {course.state === 'completed' ? 'Review' : 'Continue'} <ArrowRight aria-hidden="true" className="size-4" />
                  </Link>
                )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** "13 Jan 2027 – 24 Jan 2027" (or "From 13 Jan 2027"): a class's dates in the class's own time zone. */
export function staffClassDates(batch: Pick<StaffCourseClass, 'startsAt' | 'endsAt' | 'timeZone'>) {
  const day = (value: string) => {
    const date = new Date(value)
    try {
      return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: batch.timeZone }).format(date)
    } catch {
      return date.toISOString().slice(0, 10)
    }
  }
  return batch.endsAt ? `${day(batch.startsAt)} – ${day(batch.endsAt)}` : `From ${day(batch.startsAt)}`
}

/** Staff who accepted the first version accept the updated terms once before opening a staff-only course. */
function NewConsent({ companyId, companyName }: { companyId: string; companyName: string }) {
  // Shown only while the organization's private training is open (StaffTrainingBlock), so always the v2 terms.
  const wording = consentWording(companyName, PRIVATE_TRAINING_CONSENT_VERSION)
  return (
    <div className="mt-2 grid gap-3">
      <p className="text-sm text-navy-900">{companyName} has training courses for its staff. Before you open them, please accept the updated sharing terms.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl bg-emerald-50 p-3">
          <p className="flex items-center gap-2 text-sm font-bold text-emerald-900"><ShieldCheck aria-hidden="true" className="size-4" /> {companyName} will see</p>
          <ul className="mt-2 grid gap-1 text-sm text-emerald-950">
            {wording.shares.map((line) => <li key={line} className="flex gap-2"><Check aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{line}</li>)}
          </ul>
        </div>
        <div className="rounded-xl bg-mist-50 p-3">
          <p className="flex items-center gap-2 text-sm font-bold text-navy-950"><EyeOff aria-hidden="true" className="size-4" /> It will never see</p>
          <ul className="mt-2 grid gap-1 text-sm text-navy-900">
            {wording.neverShares.map((line) => <li key={line} className="flex gap-2"><span aria-hidden="true">·</span>{line}</li>)}
          </ul>
        </div>
      </div>
      <p className="text-xs leading-5 text-muted">{wording.summary}</p>
      <AcceptStaffConsentButton companyId={companyId} />
    </div>
  )
}
