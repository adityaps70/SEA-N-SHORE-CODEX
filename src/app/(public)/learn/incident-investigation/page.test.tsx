import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ listPublishedCourses: vi.fn(), listCourseVideoFacts: vi.fn(), listRecentListPriceSales: vi.fn(async () => []) }))
vi.mock('@/features/learning/marketplace-repository', () => ({ marketplaceRepository: { listPublishedCourses: mocks.listPublishedCourses } }))
vi.mock('@/features/learning/course-page-repository', () => ({ coursePageRepository: { listCourseVideoFacts: mocks.listCourseVideoFacts, listRecentListPriceSales: mocks.listRecentListPriceSales } }))

import IncidentInvestigationPage, { generateMetadata } from './page'

const incident = (n: number) => ({
  id: `incident-${n}`, mentorId: 'm', mentorName: 'Placeholder Trainer', slug: `example-incident-${n}`, title: `Example incident ${n}`,
  subtitle: null, description: 'A made-up incident used only here.', category: 'Incident Investigation', level: 'all_levels', language: 'English',
  thumbnailPath: null, trailerPath: null, learningOutcomes: [], requirements: [], targetAudience: [], certificateEnabled: false,
  courseFormat: 'recorded', accessType: 'free', priceMinor: 0, currency: 'INR', publishedAt: '2026-12-01T00:00:00.000Z',
})

beforeEach(() => {
  mocks.listCourseVideoFacts.mockResolvedValue(new Map([['incident-2', { videoCount: 1, durationSeconds: 540 }]]))
})
afterEach(() => { cleanup(); vi.clearAllMocks() })

describe('/learn/incident-investigation', () => {
  it('lists every course of the category, in the newest-first order it is read in', async () => {
    mocks.listPublishedCourses.mockResolvedValue([incident(2), incident(1)])
    const { container } = render(await IncidentInvestigationPage())
    expect(mocks.listPublishedCourses).toHaveBeenCalledWith({ category: 'Incident Investigation' })
    expect(screen.getByRole('heading', { level: 1, name: 'Maritime incident investigation courses' })).toBeInTheDocument()
    const cards = screen.getAllByRole('article')
    expect(cards.map((card) => within(card).getAllByRole('link')[0]!.getAttribute('href'))).toEqual(['/learn/courses/example-incident-2', '/learn/courses/example-incident-1'])
    expect(within(cards[0]!).getByText('1 video · 9 min')).toBeInTheDocument()
    const data = JSON.parse(container.querySelector('script[type="application/ld+json"]')!.innerHTML)
    expect(data['@type']).toBe('ItemList')
    expect(data.itemListElement.map((item: { position: number; url: string }) => [item.position, new URL(item.url).pathname])).toEqual([[1, '/learn/courses/example-incident-2'], [2, '/learn/courses/example-incident-1']])
  })

  it('still explains itself when there are no courses yet', async () => {
    mocks.listPublishedCourses.mockResolvedValue([])
    const { container } = render(await IncidentInvestigationPage())
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Browse all courses' })).toHaveAttribute('href', '/learn')
    expect(container.querySelector('script')).toBeNull()
  })

  it('has its own title, description and address for search engines', async () => {
    mocks.listPublishedCourses.mockResolvedValue([incident(1)])
    const metadata = await generateMetadata()
    expect(metadata).toMatchObject({ title: 'Maritime incident investigation courses', alternates: { canonical: '/learn/incident-investigation' }, openGraph: { url: '/learn/incident-investigation' } })
    expect(String(metadata.description).length).toBeLessThanOrEqual(160)
    expect(metadata.robots).toBeUndefined()
  })

  it('asks search engines to leave it out until the first course is published', async () => {
    mocks.listPublishedCourses.mockResolvedValue([])
    expect((await generateMetadata()).robots).toEqual({ index: false, follow: true })
    mocks.listPublishedCourses.mockResolvedValue([incident(1)])
    expect((await generateMetadata()).robots).toBeUndefined()
  })
})
