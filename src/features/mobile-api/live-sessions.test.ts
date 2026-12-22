import { describe, expect, it, vi } from 'vitest'
import type { BatchSession } from '@/features/learning/sessions/session-rules'
import { createMobileLiveSessions, type MobileLiveSessionsDependencies } from './live-sessions'

const viewer = { id: '0a1b2c3d-0000-4000-8000-000000000001', cognitoSub: 'sub-1', email: 'member@example.com' }
const SESSION = '11111111-1111-4111-8111-111111111111'
const NOW = new Date('2026-12-22T10:00:00.000Z')

const session = (overrides: Partial<BatchSession> = {}): BatchSession => ({
  id: SESSION, batchId: 'batch-1', seriesId: null, title: 'Ballast water', description: null,
  startsAt: '2026-12-22T10:05:00.000Z', durationMinutes: 60, meetingUrl: 'https://meet.example/abc', status: 'scheduled', recording: null,
  ...overrides,
})

function setup(overrides: Partial<MobileLiveSessionsDependencies> = {}) {
  const deps: MobileLiveSessionsDependencies = {
    upcomingForLearner: vi.fn(async () => [{ ...session(), courseTitle: 'Ballast', courseSlug: 'ballast', batchTitle: 'January' }]),
    getLearnerCourse: vi.fn(async () => ({ courseId: 'course-1' })),
    listForLearner: vi.fn(async () => ({
      batch: { id: 'batch-1', title: 'January', timeZone: 'Asia/Kolkata' }, enrollmentId: 'enrol-1', minAttendancePercent: 75,
      sessions: [
        { ...session({ id: 'past', startsAt: '2026-12-20T10:00:00.000Z', recording: { kind: 'link', url: 'https://video.example/r' } }), mark: 'present' as const, joined: true },
        { ...session(), mark: null, joined: false },
      ],
    })),
    getForViewer: vi.fn(async () => ({ session: session(), recordingPath: null, enrollmentId: 'enrol-1' })),
    recordJoin: vi.fn(async () => {}),
    readUrl: vi.fn(async () => 'https://media.example/rec.mp4?signed'),
    now: () => NOW,
    ...overrides,
  }
  return { live: createMobileLiveSessions(deps), deps }
}

describe('mobile Learn: live sessions', () => {
  it('lists the member’s next sessions without their meeting links', async () => {
    const { live, deps } = setup()
    const { sessions } = await (await live.upcoming(viewer)).json()
    expect(sessions).toEqual([{
      id: SESSION, title: 'Ballast water', description: null, startsAt: '2026-12-22T10:05:00.000Z', durationMinutes: 60, status: 'scheduled',
      join: 'open', hasRecording: false, courseTitle: 'Ballast', courseSlug: 'ballast', batchTitle: 'January',
    }])
    expect(JSON.stringify(sessions)).not.toContain('meet.example')
    expect(deps.upcomingForLearner).toHaveBeenCalledWith(viewer.id)
  })

  it('shows a course’s sessions with the member’s own attendance and the certificate rule', async () => {
    const { live, deps } = setup()
    const body = await (await live.course(viewer, 'ballast')).json()
    expect(body.batch).toEqual({ id: 'batch-1', title: 'January', timeZone: 'Asia/Kolkata' })
    expect(body.sessions.map((s: { statusLabel: string; join: string; hasRecording: boolean }) => [s.statusLabel, s.join, s.hasRecording])).toEqual([
      ['Attended', 'ended', true], ['Upcoming', 'open', false],
    ])
    expect(body.attendance).toEqual({ attended: 1, total: 2, percent: 50, required: 75 })
    expect(deps.getLearnerCourse).toHaveBeenCalledWith(viewer.id, 'ballast')
    expect(deps.listForLearner).toHaveBeenCalledWith(viewer.id, 'course-1')
    expect((await setup({ listForLearner: vi.fn(async () => null) }).live.course(viewer, 'ballast')).status).toBe(404)
    expect((await setup({ getLearnerCourse: vi.fn(async () => null) }).live.course(viewer, 'ballast')).status).toBe(404)
  })

  it('joins while Join is open: records it and gives the link', async () => {
    const { live, deps } = setup()
    expect(await (await live.join(viewer, SESSION)).json()).toEqual({ meetingUrl: 'https://meet.example/abc' })
    expect(deps.getForViewer).toHaveBeenCalledWith({ actorId: viewer.id, allCourses: false }, SESSION)
    expect(deps.recordJoin).toHaveBeenCalledWith(viewer.id, 'enrol-1', SESSION)
  })

  it('says why Join is not open, in the website’s words, and records nothing', async () => {
    const early = setup({ getForViewer: vi.fn(async () => ({ session: session({ startsAt: '2026-12-22T12:00:00.000Z' }), recordingPath: null, enrollmentId: 'enrol-1' })) })
    const response = await early.live.join(viewer, SESSION)
    expect(response.status).toBe(409)
    expect((await response.json()).error.message).toBe('Join opens 15 minutes before the session starts.')
    expect(early.deps.recordJoin).not.toHaveBeenCalled()
    const noLink = setup({ getForViewer: vi.fn(async () => ({ session: session({ meetingUrl: null }), recordingPath: null, enrollmentId: 'enrol-1' })) })
    expect((await (await noLink.live.join(viewer, SESSION)).json()).error.message).toBe('The trainer has not added the meeting link yet. Check back closer to the start.')
    expect((await setup({ getForViewer: vi.fn(async () => null) }).live.join(viewer, SESSION)).status).toBe(404)
    expect((await setup().live.join(viewer, 'nope')).status).toBe(404)
  })

  it('gives a recording: the trainer’s link, or a signed link to an upload', async () => {
    const linked = setup({ getForViewer: vi.fn(async () => ({ session: session({ recording: { kind: 'link', url: 'https://video.example/r' } }), recordingPath: null, enrollmentId: 'enrol-1' })) })
    expect(await (await linked.live.recording(viewer, SESSION)).json()).toEqual({ url: 'https://video.example/r' })
    const uploaded = setup({ getForViewer: vi.fn(async () => ({ session: session({ recording: { kind: 'upload', contentType: 'video/mp4' } }), recordingPath: 'learning/rec.mp4', enrollmentId: 'enrol-1' })) })
    expect(await (await uploaded.live.recording(viewer, SESSION)).json()).toEqual({ url: 'https://media.example/rec.mp4?signed' })
    expect(uploaded.deps.readUrl).toHaveBeenCalledWith('learning/rec.mp4')
    expect((await setup().live.recording(viewer, SESSION)).status).toBe(404)
  })
})
