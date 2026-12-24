import { z } from 'zod'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import type { LearnerCourse } from '@/features/learning/learner-course-repository'
import type { LearnerBatchSessions, UpcomingLearnerSession } from '@/features/learning/sessions/session-repository'
import { attendanceSummary, JOIN_NOTICES, joinState, learnerSessionStatus, type AttendanceMark, type BatchSession } from '@/features/learning/sessions/session-rules'
import { mobileError, mobileJson } from './http'

/**
 * Mobile app (API v1, batch 8): live sessions of the batches the member is enrolled in, as the website's Sessions tab
 * and My Learning show them. A learner sees only their own batch's sessions while their access is open, and only their
 * own attendance (the website's session repository). The meeting link is never listed: Join gives it out only while
 * Join is open (15 minutes before the start until the end), and records the join, as the website's Join does.
 *
 * GET  /learn/sessions                       { sessions: MobileUpcomingSession[] }   the next sessions across batches
 * GET  /learn/courses/:slug/sessions         { batch, sessions: MobileLearnerSession[], attendance } | 404
 * POST /learn/sessions/:id/join              { meetingUrl } | 409 conflict with why Join is not open
 * GET  /learn/sessions/:id/recording         { url }   a short-lived signed link, or the trainer's link
 *
 * Platform admins have no admin powers here: the website checks those against its own sign-in.
 */

type JoinState = ReturnType<typeof joinState>

export type MobileSession = {
  id: string
  title: string
  description: string | null
  startsAt: string
  durationMinutes: number
  status: BatchSession['status']
  /** Whether Join is open now, and why not. */
  join: JoinState
  hasRecording: boolean
}
export type MobileUpcomingSession = MobileSession & { courseTitle: string; courseSlug: string; batchTitle: string }
export type MobileLearnerSession = MobileSession & { mark: AttendanceMark | null; joined: boolean; statusLabel: string }

type SessionViewer = { actorId: string; allCourses: boolean }
type FoundSession = { session: BatchSession; recordingPath: string | null; enrollmentId: string | null }

export type MobileLiveSessionsDependencies = {
  upcomingForLearner: (learnerId: string) => Promise<UpcomingLearnerSession[]>
  getLearnerCourse: (learnerId: string, slug: string) => Promise<Pick<LearnerCourse, 'courseId'> | null>
  listForLearner: (learnerId: string, courseId: string) => Promise<LearnerBatchSessions | null>
  getForViewer: (viewer: SessionViewer, sessionId: string) => Promise<FoundSession | null>
  recordJoin: (learnerId: string, enrollmentId: string, sessionId: string) => Promise<void>
  readUrl: (storagePath: string) => Promise<string | null>
  now?: () => Date
}

const uuid = z.string().uuid()
const slugSchema = z.string().min(1).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const NOT_FOUND = 'This session isn’t available.'

export function createMobileLiveSessions(deps: MobileLiveSessionsDependencies) {
  const now = () => deps.now?.() ?? new Date()
  const view = (session: BatchSession, at: Date): MobileSession => ({
    id: session.id,
    title: session.title,
    description: session.description,
    startsAt: session.startsAt,
    durationMinutes: session.durationMinutes,
    status: session.status,
    join: joinState(session, at),
    hasRecording: Boolean(session.recording),
  })
  // Only the member's own: never staff powers from the app (the website's check needs its own sign-in).
  const viewerOf = (user: AwsVerifiedUser): SessionViewer => ({ actorId: user.id, allCourses: false })

  return {
    async upcoming(user: AwsVerifiedUser) {
      const at = now()
      const sessions = await deps.upcomingForLearner(user.id)
      return mobileJson({
        sessions: sessions.map((session): MobileUpcomingSession => ({
          ...view(session, at), courseTitle: session.courseTitle, courseSlug: session.courseSlug, batchTitle: session.batchTitle,
        })),
      })
    },

    async course(user: AwsVerifiedUser, slug: string) {
      if (!slugSchema.safeParse(slug).success) return mobileError(404, 'not_found', 'This course has no live sessions for you.')
      const course = await deps.getLearnerCourse(user.id, slug)
      const batch = course ? await deps.listForLearner(user.id, course.courseId) : null
      if (!batch) return mobileError(404, 'not_found', 'This course has no live sessions for you.')
      const at = now()
      const summary = attendanceSummary(batch.sessions.map((session) => ({
        startsAt: session.startsAt, status: session.status, mark: session.mark, joined: session.joined && Date.parse(session.startsAt) <= at.getTime(),
      })))
      return mobileJson({
        batch: batch.batch,
        sessions: batch.sessions.map((session): MobileLearnerSession => ({
          ...view(session, at), mark: session.mark, joined: session.joined, statusLabel: learnerSessionStatus(session, session.mark, session.joined, at),
        })),
        attendance: { ...summary, required: batch.minAttendancePercent },
      })
    },

    async join(user: AwsVerifiedUser, sessionId: string) {
      const found = uuid.safeParse(sessionId).success ? await deps.getForViewer(viewerOf(user), sessionId) : null
      if (!found) return mobileError(404, 'not_found', NOT_FOUND)
      const state = joinState(found.session, now())
      if (state !== 'open' || !found.session.meetingUrl) {
        return mobileError(409, 'conflict', JOIN_NOTICES[state] ?? 'Join is not open for this session.')
      }
      if (found.enrollmentId) await deps.recordJoin(user.id, found.enrollmentId, sessionId)
      return mobileJson({ meetingUrl: found.session.meetingUrl })
    },

    async recording(user: AwsVerifiedUser, sessionId: string) {
      const found = uuid.safeParse(sessionId).success ? await deps.getForViewer(viewerOf(user), sessionId) : null
      const recording = found?.session.recording
      if (!found || !recording) return mobileError(404, 'not_found', 'This recording isn’t available.')
      const url = recording.kind === 'link' ? recording.url : found.recordingPath ? await deps.readUrl(found.recordingPath) : null
      if (!url) return mobileError(404, 'not_found', 'This recording isn’t available.')
      return mobileJson({ url })
    },
  }
}
