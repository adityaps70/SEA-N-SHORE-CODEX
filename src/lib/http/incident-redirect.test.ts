import { NextRequest } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { incidentCandidateSlug, incidentRedirect, setIncidentSlugLookup } from './incident-redirect'

const INCIDENT = 'lem-verbena-engine-room-fire'
const LESSON = '33333333-3333-4333-8333-333333333333'
const request = (path: string, method = 'GET') => new NextRequest(new URL(path, 'https://seanshore.in'), { method })

afterEach(() => setIncidentSlugLookup(null))

describe('incident redirects (26 Dec): old course addresses of an incident move for good to its own page', () => {
  it.each([
    `/learn/courses/${INCIDENT}`,
    `/learn/courses/${INCIDENT}/learn`,
    `/learn/courses/${INCIDENT}/learn?lesson=${LESSON}`,
    `/learn/courses/${INCIDENT}/learn/anything/deeper`,
    `/learn/courses/${INCIDENT}/preview/${LESSON}`,
  ])('%s → /learn/incidents/<slug> (308), signed out too', async (path) => {
    const lookup = vi.fn(async () => true)
    setIncidentSlugLookup(lookup)
    const response = await incidentRedirect(request(path))
    expect(response?.status).toBe(308)
    expect(response?.headers.get('location')).toBe(`https://seanshore.in/learn/incidents/${INCIDENT}`)
    expect(lookup).toHaveBeenCalledWith(INCIDENT)
  })

  it('leaves a real course, other addresses, other methods and a failed lookup alone', async () => {
    const lookup = vi.fn(async (slug: string) => slug === INCIDENT)
    setIncidentSlugLookup(lookup)
    expect(await incidentRedirect(request('/learn/courses/sire-2-readiness'))).toBeNull()
    expect(await incidentRedirect(request('/learn/courses/sire-2-readiness/learn'))).toBeNull()
    expect(await incidentRedirect(request(`/learn/courses/${INCIDENT}`, 'POST'))).toBeNull()
    expect(await incidentRedirect(request(`/learn/incidents/${INCIDENT}`))).toBeNull()
    expect(await incidentRedirect(request('/learn'))).toBeNull()
    expect(incidentCandidateSlug(`/learn/courses/${INCIDENT}/reviews`)).toBeNull()
    expect(incidentCandidateSlug('/learn/courses/Not_A_Slug')).toBeNull()
    setIncidentSlugLookup(async () => { throw new Error('db down') })
    expect(await incidentRedirect(request(`/learn/courses/${INCIDENT}`))).toBeNull()
    setIncidentSlugLookup(null)
    expect(await incidentRedirect(request(`/learn/courses/${INCIDENT}`))).toBeNull()
  })

  it('asks once a minute per slug', async () => {
    const lookup = vi.fn(async () => true)
    setIncidentSlugLookup(lookup)
    await incidentRedirect(request(`/learn/courses/${INCIDENT}`), 1_000)
    await incidentRedirect(request(`/learn/courses/${INCIDENT}/learn`), 30_000)
    expect(lookup).toHaveBeenCalledTimes(1)
    await incidentRedirect(request(`/learn/courses/${INCIDENT}`), 70_000)
    expect(lookup).toHaveBeenCalledTimes(2)
  })
})
