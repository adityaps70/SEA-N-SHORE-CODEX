import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IncidentCardData } from '@/features/learning/incident-repository'

const mocks = vi.hoisted(() => ({ listIncidentCards: vi.fn() }))
vi.mock('@/features/learning/incident-repository', () => ({ incidentRepository: { listIncidentCards: mocks.listIncidentCards } }))

import IncidentsPage, { generateMetadata } from './page'

const FORBIDDEN = /\b(course|courses|enrol|enroll|enrolment|enrollment|trainer|level|certificate)\b/i
const card = (n: number, extra: Partial<IncidentCardData> = {}): IncidentCardData => ({
  id: `incident-${n}`, slug: `incident-${n}`, title: `Example incident ${n}`, intro: 'Intro', thumbnailPath: `learning/made-up/${n}.jpg`, minutes: 10,
  facts: { incidentType: 'Engine room fire', place: 'Mobile, USA', date: { iso: '2025-01-04', label: '4 January 2025', month: 'January 2025', shortMonth: 'Jan 2025' } },
  publishedAt: `2026-12-2${n}T00:00:00.000Z`, ...extra,
})

afterEach(() => cleanup())

describe('/learn/incidents (26 Dec)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('lists every incident newest first as small cards in a grid, with an ItemList for search engines', async () => {
    mocks.listIncidentCards.mockResolvedValue([card(3), card(2), card(1, { facts: {}, minutes: null })])
    const { container } = render(await IncidentsPage())
    expect(screen.getByRole('heading', { level: 1, name: 'Incident Investigation' })).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Incident Investigation' })
    expect(list).toHaveClass('grid')
    const links = within(list).getAllByRole('link')
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/learn/incidents/incident-3', '/learn/incidents/incident-2', '/learn/incidents/incident-1'])
    expect(within(links[0]!).getByText('Mobile, Jan 2025')).toBeInTheDocument()
    // A missing place, date and length leave their lines out.
    expect(links[2]!.textContent).toBe('Example incident 1')
    const data = JSON.parse(container.querySelector('script[type="application/ld+json"]')!.textContent!)
    expect(data['@type']).toBe('ItemList')
    expect(data.itemListElement.map((item: { url: string }) => item.url.replace(/^https?:\/\/[^/]+/, ''))).toEqual(['/learn/incidents/incident-3', '/learn/incidents/incident-2', '/learn/incidents/incident-1'])
    expect(container.textContent).not.toMatch(FORBIDDEN)
    // No old "Incidents" heading, title or label left.
    const labels = [...container.querySelectorAll('[aria-label]')].map((element) => element.getAttribute('aria-label')).join(' ')
    expect(`${container.textContent} ${labels}`).not.toMatch(/\bIncidents\b|\bIncident\b(?! Investigation)/)
    expect(JSON.stringify(data)).not.toMatch(/Course/)
  })

  it('is indexed once an incident is published, with its own title, description and canonical address', async () => {
    mocks.listIncidentCards.mockResolvedValue([card(1)])
    const metadata = await generateMetadata()
    expect(metadata).toMatchObject({
      title: 'Incident Investigation',
      alternates: { canonical: '/learn/incidents' },
      openGraph: { url: '/learn/incidents', title: 'Incident Investigation', siteName: 'Sea N Shore · Incident Investigation' },
      twitter: { title: 'Incident Investigation' },
    })
    expect(metadata.robots).toBeUndefined()
    expect(JSON.stringify(metadata)).not.toMatch(FORBIDDEN)
    mocks.listIncidentCards.mockResolvedValue([])
    expect(await generateMetadata()).toMatchObject({ robots: { index: false, follow: true } })
    render(await IncidentsPage())
    expect(screen.getByText('No incidents published yet.')).toBeInTheDocument()
  })
})
