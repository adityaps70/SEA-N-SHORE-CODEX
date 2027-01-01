import type { QueryResultRow } from 'pg'
import { describe, expect, it, vi } from 'vitest'
import { createSiteVisitsRepository, SiteVisitsUnavailableError } from './repository'
import { runSiteVisitCleanup } from './visit-cleanup'
import {
  isBotUserAgent, MEMBER_PAGES_PATH, PROFILE_PAGES_PATH, visitCountry, visitDay, visitDevice, visitorCode, visitPath, visitSource,
} from './visit-policy'

type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>
const JOB = '0b9a4a52-6f0e-4d7c-9b39-2f8f3a1c5e10'
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'

describe('which page a visit counts under (SEO round 1, item 9)', () => {
  it('keeps public page addresses', () => {
    for (const path of ['/', '/jobs', `/jobs/${JOB}`, '/learn/courses/sire-2-readiness', '/learn/incidents', '/learn/incidents/lem-verbena-engine-room-fire', '/guides/how-to-renew-your-coc', '/organizations/harbour-minds', '/pricing', '/auth/sign-in']) {
      expect(visitPath(path)).toBe(path)
    }
    expect(visitPath(`/jobs/${JOB.toUpperCase()}/`)).toBe(`/jobs/${JOB}`)
    expect(visitPath('/jobs?rank=master#top')).toBe('/jobs')
  })

  it('never keeps a member’s name or a private address', () => {
    expect(visitPath('/people/some-member')).toBe(PROFILE_PAGES_PATH)
    for (const path of ['/messages/123', '/settings', '/home', '/organizations/register', '/jobs/saved', '/learn/my-learning']) {
      expect(visitPath(path)).toBe(MEMBER_PAGES_PATH)
    }
  })

  it('does not count admin, API or malformed addresses', () => {
    for (const path of ['/admin', '/admin/guides', '/api/health', 'jobs', '', null, 42, `/${'x'.repeat(600)}`]) expect(visitPath(path)).toBeNull()
  })
})

describe('visit details', () => {
  it('skips robots and scripts', () => {
    expect(isBotUserAgent(CHROME)).toBe(false)
    for (const agent of [null, '', 'curl/8.0', 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'Mozilla/5.0 HeadlessChrome/131.0 Safari/537.36', 'WhatsApp/2.23.20.0 A']) {
      expect(isBotUserAgent(agent)).toBe(true)
    }
  })

  it('reads the device type', () => {
    expect(visitDevice(CHROME)).toBe('desktop')
    expect(visitDevice(IPHONE)).toBe('mobile')
    expect(visitDevice('Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 Chrome/131.0 Safari/537.36')).toBe('tablet')
    expect(visitDevice('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36')).toBe('mobile')
  })

  it('keeps only the name of the site a visit came from', () => {
    const hosts = ['seanshore.in', 'www.seaandshore.in']
    expect(visitSource('https://www.google.com/search?q=sea+n+shore+jobs', hosts)).toBe('google.com')
    expect(visitSource('https://seanshore.in/jobs', hosts)).toBe('internal')
    expect(visitSource('https://seaandshore.in/', hosts)).toBe('internal')
    expect(visitSource('', hosts)).toBe('direct')
    expect(visitSource('not a url', hosts)).toBe('direct')
    expect(visitSource(undefined, hosts)).toBe('direct')
  })

  it('keeps a real two-letter country only', () => {
    expect(visitCountry('in')).toBe('IN')
    expect(visitCountry('XX')).toBeNull()
    expect(visitCountry('India')).toBeNull()
    expect(visitCountry(null)).toBeNull()
  })

  it('uses the India date', () => {
    expect(visitDay(new Date('2026-12-08T19:00:00.000Z'))).toBe('2026-12-09')
    expect(visitDay(new Date('2026-12-08T18:00:00.000Z'))).toBe('2026-12-08')
  })

  it('makes a visitor code that cannot show the address and changes with the day key', () => {
    const one = visitorCode({ salt: 'a'.repeat(48), ip: '203.0.113.7', userAgent: CHROME })
    expect(one).toMatch(/^[0-9a-f]{20}$/)
    expect(one).not.toContain('203')
    expect(visitorCode({ salt: 'a'.repeat(48), ip: '203.0.113.7', userAgent: CHROME })).toBe(one)
    expect(visitorCode({ salt: 'b'.repeat(48), ip: '203.0.113.7', userAgent: CHROME })).not.toBe(one)
  })
})

describe('site visits repository', () => {
  it('makes one key a day and reuses it from memory', async () => {
    const query = vi.fn<Query>(async () => [{ key: 'k'.repeat(48) }])
    const repository = createSiteVisitsRepository({ query })
    expect(await repository.dayKey('2026-12-09')).toBe('k'.repeat(48))
    expect(await repository.dayKey('2026-12-09')).toBe('k'.repeat(48))
    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0]![0]).toContain('on conflict (day) do nothing')
    await repository.dayKey('2026-12-10')
    expect(query).toHaveBeenCalledTimes(2)
  })

  it('adds a view, not a visitor, when the same visitor opens a page again', async () => {
    const query = vi.fn<Query>(async () => [])
    await createSiteVisitsRepository({ query }).record({ day: '2026-12-09', path: '/jobs', visitor: 'a'.repeat(20), source: 'google.com', country: 'IN', device: 'mobile', member: false })
    expect(query.mock.calls[0]![0]).toContain('on conflict (day, path, visitor)')
    expect(query.mock.calls[0]![0]).toContain('views = least(public.site_visits.views + 1, 10000)')
    expect(query.mock.calls[0]![1]).toEqual(['2026-12-09', '/jobs', 'a'.repeat(20), 'google.com', 'IN', 'mobile', false])
  })

  it('deletes old day keys and old visits', async () => {
    const query = vi.fn<Query>()
      .mockResolvedValueOnce([{ day: '2026-12-06' }])
      .mockResolvedValueOnce([{ count: 12 }])
    expect(await runSiteVisitCleanup(new Date('2026-12-09T06:00:00.000Z'), createSiteVisitsRepository({ query }))).toEqual({ keys: 1, visits: 12 })
    expect(query.mock.calls[0]![0]).toContain('day < $1::date - 1')
    expect(query.mock.calls[0]![1]).toEqual(['2026-12-09'])
    expect(query.mock.calls[1]![1]).toEqual(['2026-12-09', 400])
  })

  it('cleans up quietly before the tables exist', async () => {
    const query = vi.fn<Query>(async () => { throw Object.assign(new Error('missing'), { code: '42P01' }) })
    expect(await runSiteVisitCleanup(new Date(), createSiteVisitsRepository({ query }))).toEqual({ keys: 0, visits: 0 })
    await expect(createSiteVisitsRepository({ query }).report('2026-12-01', '2026-12-09')).rejects.toBeInstanceOf(SiteVisitsUnavailableError)
  })

  it('reports totals, days, pages, outside sources, countries and devices', async () => {
    const query = vi.fn<Query>(async (text) => {
      if (text.includes('signed_out_visitors')) return [{ visitors: 30, views: 75, signed_out_visitors: 21 }]
      if (text.includes("to_char(v.day")) return [{ day: '2026-12-09', visitors: 30, views: 75 }]
      if (text.includes("v.source <> 'internal'")) return [{ label: 'google.com', visitors: 12, views: 20 }]
      return [{ label: '/jobs', visitors: 10, views: 30 }]
    })
    const report = await createSiteVisitsRepository({ query }).report('2026-12-01', '2026-12-09', { signedOutOnly: true })
    expect(report.totals).toEqual({ visitors: 30, views: 75, signedOutVisitors: 21 })
    expect(report.days).toEqual([{ day: '2026-12-09', visitors: 30, views: 75 }])
    expect(report.sources).toEqual([{ label: 'google.com', visitors: 12, views: 20 }])
    expect(report.pages[0]).toEqual({ label: '/jobs', visitors: 10, views: 30 })
    expect(query.mock.calls.every(([text]) => text.includes('and not v.member'))).toBe(true)
  })
})
