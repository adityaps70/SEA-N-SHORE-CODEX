// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { INCIDENT_CAPTION_LINK_TTL_SECONDS, signedIncidentCaptionUrl } from '@/features/learning/incident-caption-link'

const mocks = vi.hoisted(() => ({
  getVerifiedUser: vi.fn(),
  captionPathForViewer: vi.fn(),
  incidentCaptionPath: vi.fn(),
  getMediaObject: vi.fn(),
}))

vi.mock('@/features/auth/queries', () => ({ getVerifiedUser: mocks.getVerifiedUser }))
vi.mock('@/features/learning/caption-repository', () => ({
  captionRepository: { captionPathForViewer: mocks.captionPathForViewer, incidentCaptionPath: mocks.incidentCaptionPath },
}))
vi.mock('@/lib/aws/storage', () => ({ getMediaObject: mocks.getMediaObject }))

import { GET } from './route'

const VIDEO = '33333333-3333-4333-8333-333333333333'
const OTHER = '66666666-6666-4666-8666-666666666666'
const ORIGIN = 'https://seanshore.net'
const VTT = 'WEBVTT\n\n00:00.000 --> 00:02.000\nThe alarm sounded.\n'

function get(url: string, lessonId = VIDEO) {
  return GET(new Request(url), { params: Promise.resolve({ lessonId }) })
}

/**
 * Incident Investigation, members only (owner, 26 Dec): an incident's captions need a signed-in member (by session) or
 * the app's short-lived signed address; signed out, 404. The repository rules themselves are checked on the real schema
 * (incidents.integration.test.ts, player-media.integration.test.ts).
 */
describe('/api/learn/captions/[lessonId]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('REALTIME_TICKET_SECRET', 'r'.repeat(48))
    mocks.getVerifiedUser.mockResolvedValue(null)
    // The repository's incident rule: signed out nothing; a signed-in member the incident's captions.
    mocks.captionPathForViewer.mockImplementation(async (lessonId: string, viewerId: string | null) => (viewerId && lessonId === VIDEO ? 'learning/made-up/video.vtt' : null))
    mocks.incidentCaptionPath.mockImplementation(async (lessonId: string) => (lessonId === VIDEO ? 'learning/made-up/video.vtt' : null))
    mocks.getMediaObject.mockResolvedValue({ body: new TextEncoder().encode(VTT) })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('is a 404 signed out for an incident video', async () => {
    const response = await get(`${ORIGIN}/api/learn/captions/${VIDEO}`)
    expect(response.status).toBe(404)
    expect(await response.text()).not.toContain('WEBVTT')
    expect(mocks.captionPathForViewer).toHaveBeenCalledWith(VIDEO, null)
    expect(mocks.incidentCaptionPath).not.toHaveBeenCalled()
    expect(mocks.getMediaObject).not.toHaveBeenCalled()
  })

  it('is a 200 for a signed-in member by session, with no enrolment step', async () => {
    mocks.getVerifiedUser.mockResolvedValue({ id: 'profile-1' })
    const response = await get(`${ORIGIN}/api/learn/captions/${VIDEO}`)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/vtt; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('private, max-age=300')
    expect(await response.text()).toBe(VTT)
    expect(mocks.captionPathForViewer).toHaveBeenCalledWith(VIDEO, 'profile-1')
  })

  it('is a 200 with a valid signed address and no session (the app)', async () => {
    const url = signedIncidentCaptionUrl(VIDEO, ORIGIN)!
    const response = await get(url)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(VTT)
    expect(mocks.incidentCaptionPath).toHaveBeenCalledWith(VIDEO)
    // A signature only ever opens the incident rule, never the session or course rules.
    expect(mocks.getVerifiedUser).not.toHaveBeenCalled()
    expect(mocks.captionPathForViewer).not.toHaveBeenCalled()
  })

  it('is a 404 for an expired signed address', async () => {
    const url = signedIncidentCaptionUrl(VIDEO, ORIGIN)!
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + (INCIDENT_CAPTION_LINK_TTL_SECONDS + 5) * 1000)
    const response = await get(url)
    expect(response.status).toBe(404)
    expect(mocks.incidentCaptionPath).not.toHaveBeenCalled()
    expect(mocks.getMediaObject).not.toHaveBeenCalled()
  })

  it('is a 404 for a tampered signature, a signature for another lesson, or a half address, even for a member', async () => {
    mocks.getVerifiedUser.mockResolvedValue({ id: 'profile-1' })
    const url = new URL(signedIncidentCaptionUrl(VIDEO, ORIGIN)!)
    const sig = url.searchParams.get('sig')!
    const tampered = new URL(url)
    tampered.searchParams.set('sig', `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`)
    expect((await get(tampered.toString())).status).toBe(404)

    const forOther = new URL(signedIncidentCaptionUrl(OTHER, ORIGIN)!)
    expect((await get(`${ORIGIN}/api/learn/captions/${VIDEO}${forOther.search}`)).status).toBe(404)

    expect((await get(`${ORIGIN}/api/learn/captions/${VIDEO}?exp=${url.searchParams.get('exp')}`)).status).toBe(404)
    expect(mocks.incidentCaptionPath).not.toHaveBeenCalled()
    expect(mocks.getMediaObject).not.toHaveBeenCalled()
  })

  it('is a 404 for a signed address to something that is not a published incident video', async () => {
    const response = await get(signedIncidentCaptionUrl(OTHER, ORIGIN)!, OTHER)
    expect(response.status).toBe(404)
    expect(mocks.incidentCaptionPath).toHaveBeenCalledWith(OTHER)
  })

  it('refuses every signature when the signing secret is missing', async () => {
    const url = signedIncidentCaptionUrl(VIDEO, ORIGIN)!
    vi.stubEnv('REALTIME_TICKET_SECRET', '')
    expect((await get(url)).status).toBe(404)
    expect(mocks.incidentCaptionPath).not.toHaveBeenCalled()
  })
})
