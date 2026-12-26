// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { INCIDENT_CAPTION_LINK_TTL_SECONDS, signedIncidentCaptionUrl, verifyIncidentCaptionSignature } from './incident-caption-link'

const environment = { REALTIME_TICKET_SECRET: 'x'.repeat(48) }
const lesson = '7d1f2a3b-4c5d-4e6f-9a8b-1c2d3e4f5a6b'
const otherLesson = '00000000-0000-4000-8000-000000000000'
const now = Date.UTC(2026, 11, 26, 10, 0, 0)
const origin = 'https://seanshore.net'

function paramsOf(url: string) {
  return new URL(url).searchParams
}

describe('signed incident caption addresses (Incident Investigation, members only)', () => {
  it('signs one lesson for two hours (never shorter than the video address), as a full address on the site’s own captions route', () => {
    const url = signedIncidentCaptionUrl(lesson, origin, { now, environment })!
    const parsed = new URL(url)
    expect(parsed.protocol).toBe('https:')
    expect(parsed.origin).toBe(origin)
    expect(parsed.pathname).toBe(`/api/learn/captions/${lesson}`)
    expect(Number(parsed.searchParams.get('exp'))).toBe(now / 1000 + INCIDENT_CAPTION_LINK_TTL_SECONDS)
    expect(INCIDENT_CAPTION_LINK_TTL_SECONDS).toBe(7200)
    expect(verifyIncidentCaptionSignature(lesson, parsed.searchParams, { now, environment })).toEqual({ ok: true })
  })

  it('refuses another lesson, a tampered signature or expiry, an expired address and another secret', () => {
    const params = paramsOf(signedIncidentCaptionUrl(lesson, origin, { now, environment })!)
    expect(verifyIncidentCaptionSignature(otherLesson, params, { now, environment })).toEqual({ ok: false, reason: 'bad_signature' })

    const tampered = new URLSearchParams(params)
    const sig = tampered.get('sig')!
    tampered.set('sig', `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`)
    expect(verifyIncidentCaptionSignature(lesson, tampered, { now, environment })).toEqual({ ok: false, reason: 'bad_signature' })

    const longer = new URLSearchParams(params)
    longer.set('exp', String(Number(params.get('exp')) - 60))
    expect(verifyIncidentCaptionSignature(lesson, longer, { now, environment })).toEqual({ ok: false, reason: 'bad_signature' })

    const later = now + (INCIDENT_CAPTION_LINK_TTL_SECONDS + 1) * 1000
    expect(verifyIncidentCaptionSignature(lesson, params, { now: later, environment })).toEqual({ ok: false, reason: 'expired' })
    expect(verifyIncidentCaptionSignature(lesson, params, { now, environment: { REALTIME_TICKET_SECRET: 'y'.repeat(48) } })).toEqual({ ok: false, reason: 'bad_signature' })
  })

  it('refuses an address claiming to live longer than two hours, and malformed or missing parts', () => {
    const future = paramsOf(signedIncidentCaptionUrl(lesson, origin, { now: now + 3 * 60 * 60 * 1000, environment })!)
    expect(verifyIncidentCaptionSignature(lesson, future, { now, environment })).toEqual({ ok: false, reason: 'expired' })
    expect(verifyIncidentCaptionSignature(lesson, new URLSearchParams(), { now, environment })).toEqual({ ok: false, reason: 'absent' })
    expect(verifyIncidentCaptionSignature(lesson, new URLSearchParams({ exp: '1' }), { now, environment })).toEqual({ ok: false, reason: 'malformed' })
    expect(verifyIncidentCaptionSignature(lesson, new URLSearchParams({ exp: '1798279200', sig: 'short' }), { now, environment })).toEqual({ ok: false, reason: 'malformed' })
  })

  it('issues and accepts nothing without the existing signing secret', () => {
    expect(signedIncidentCaptionUrl(lesson, origin, { now, environment: {} })).toBeNull()
    expect(signedIncidentCaptionUrl(lesson, origin, { now, environment: { REALTIME_TICKET_SECRET: 'short' } })).toBeNull()
    const params = paramsOf(signedIncidentCaptionUrl(lesson, origin, { now, environment })!)
    expect(verifyIncidentCaptionSignature(lesson, params, { now, environment: {} })).toEqual({ ok: false, reason: 'not_configured' })
  })
})
