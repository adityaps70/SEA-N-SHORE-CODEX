import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketplaceCourse } from '@/features/learning/marketplace-repository'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  getMentorApplicationState: vi.fn(),
  getAccessContext: vi.fn(),
  listUserOrganizations: vi.fn(),
  listPublishedCourses: vi.fn(),
  listRecentListPriceSales: vi.fn(async () => [] as unknown[]),
  listCourseVideoFacts: vi.fn(async () => new Map<string, unknown>()),
}))

vi.mock('@/features/learning/course-page-repository', () => ({
  coursePageRepository: { listRecentListPriceSales: mocks.listRecentListPriceSales, listCourseVideoFacts: mocks.listCourseVideoFacts },
}))

vi.mock('@/features/auth/queries', () => ({ getVerifiedUser: mocks.requireAwsUser }))
vi.mock('@/features/access/server', () => ({ getAccessContext: mocks.getAccessContext }))
vi.mock('@/features/organizations/repository', () => ({
  organizationRepository: { listUserOrganizations: mocks.listUserOrganizations },
}))
vi.mock('@/features/learning/repository', () => ({
  learningRepository: {
    getMentorApplicationState: mocks.getMentorApplicationState,
  },
}))
vi.mock('@/features/learning/marketplace-repository', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/features/learning/marketplace-repository')>()
  return {
    ...original,
    marketplaceRepository: {
      listPublishedCourses: mocks.listPublishedCourses,
    },
  }
})

import LearnPage from './page'

const course: MarketplaceCourse = {
  id: '11111111-1111-4111-8111-111111111111',
  mentorId: '22222222-2222-4222-8222-222222222222',
  mentorName: 'Capt. Maya Singh',
  slug: 'sire-2-readiness-for-tanker-officers',
  title: 'SIRE 2.0 Readiness for Tanker Officers',
  subtitle: 'Practical inspection readiness from a Master Mariner',
  description: 'A practical maritime course covering evidence-led SIRE 2.0 preparation, officer readiness and onboard execution.',
  category: 'SIRE 2.0',
  level: 'advanced',
  language: 'English',
  thumbnailPath: 'learning/courses/sire-2/thumbnail.jpg',
  trailerPath: 'learning/courses/sire-2/trailer.mp4',
  learningOutcomes: ['Prepare evidence for SIRE 2.0 interviews', 'Run an effective onboard readiness review'],
  requirements: ['Officer-level tanker experience'],
  targetAudience: ['Deck officers', 'Marine superintendents'],
  certificateEnabled: true,
  courseFormat: 'recorded',
  accessType: 'paid',
  priceMinor: 2_000_000,
  currency: 'INR',
  publishedAt: '2026-09-14T12:00:00.000Z',
}

type LearnPageSearch = {
  category?: string
  search?: string
}

type TestLearnPage = (props: {
  searchParams: Promise<LearnPageSearch>
}) => ReturnType<typeof LearnPage> | Promise<ReturnType<typeof LearnPage>>

async function renderLearnPage(searchParams: LearnPageSearch = {}) {
  const page = LearnPage as unknown as TestLearnPage
  render(await page({ searchParams: Promise.resolve(searchParams) }))
}

afterEach(() => {
  cleanup()
})

describe('/learn marketplace', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAwsUser.mockResolvedValue({ id: 'user-1', cognitoSub: 'sub-1', email: 'maya@example.com' })
    mocks.getMentorApplicationState.mockResolvedValue({ kind: 'none' })
    mocks.getAccessContext.mockResolvedValue({
      personalPlan: 'free',
      personalEntitlements: ['job.apply', 'event.attend', 'course.enroll'],
      verifications: [],
      organizationMemberships: [],
      accountActive: true,
    })
    mocks.listUserOrganizations.mockResolvedValue([])
    mocks.listPublishedCourses.mockResolvedValue([course])
  })

  it('renders real published courses from verified maritime trainers with their configured price', async () => {
    await renderLearnPage()

    expect(mocks.listPublishedCourses).toHaveBeenCalledWith({ category: null, search: null })
    expect(screen.getByRole('heading', { name: 'Learn from verified maritime professionals.' })).toBeInTheDocument()
    expect(screen.getByRole('searchbox', { name: 'Search maritime courses' })).toHaveValue('')
    expect(screen.getByRole('link', { name: 'SIRE 2.0 Readiness for Tanker Officers' })).toHaveAttribute(
      'href',
      '/learn/courses/sire-2-readiness-for-tanker-officers',
    )
    expect(screen.getByText('Capt. Maya Singh')).toBeInTheDocument()
    expect(screen.getByText('Verified trainer')).toBeInTheDocument()
    // Course card badge, the desktop category option and the phone category chip.
    expect(screen.getAllByText('SIRE 2.0')).toHaveLength(3)
    expect(screen.getByText('Advanced')).toBeInTheDocument()
    expect(screen.getByText('Recorded')).toBeInTheDocument()
    expect(screen.getByText('₹20,000')).toBeInTheDocument()
    expect(screen.queryByText('Free')).not.toBeInTheDocument()
    expect(screen.getByText('Certificate')).toBeInTheDocument()
    expect(screen.getByText('Prepare evidence for SIRE 2.0 interviews')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Trainer verification' })).toHaveAttribute('href', '/learn/teach')

    // Round E (E8): nothing is laid over the thumbnail; the price and category are in the card body.
    const cover = screen.getByRole('img', { name: 'SIRE 2.0 Readiness for Tanker Officers course cover' }).parentElement!
    expect(cover).toHaveClass('aspect-video')
    expect(cover).not.toHaveTextContent('₹20,000')
    expect(cover).not.toHaveTextContent('SIRE 2.0')
    expect(screen.getByText('₹20,000').closest('article')).toContainElement(screen.getByRole('link', { name: 'SIRE 2.0 Readiness for Tanker Officers' }))
  })

  it('shows the publishing organization\'s logo on the course card, and the initial when there is none (round H, H6)', async () => {
    mocks.listPublishedCourses.mockResolvedValue([
      { ...course, id: 'org-course', slug: 'org-course', title: 'Placeholder Organization Course', mentorName: 'Placeholder Academy', publisherLogoUrl: '/api/company-logo/c1?v=logo.png' },
      course,
    ])
    await renderLearnPage()
    const [orgAvatar, trainerAvatar] = screen.getAllByTestId('course-publisher-avatar')
    expect(orgAvatar!.querySelector('img')).toHaveAttribute('src', '/api/company-logo/c1?v=logo.png')
    expect(orgAvatar!.closest('article')).toHaveTextContent('Placeholder Academy')
    expect(trainerAvatar!.querySelector('img')).toBeNull()
    expect(trainerAvatar).toHaveTextContent('C')
  })

  it('replaces the teaching application CTA with Learning Studio for an approved active trainer', async () => {
    mocks.getMentorApplicationState.mockResolvedValue({
      kind: 'mentor',
      applicationId: '33333333-3333-4333-8333-333333333333',
      status: 'approved',
      submittedAt: '2026-09-14T12:00:00.000Z',
      updatedAt: '2026-09-14T14:00:00.000Z',
      adminReviewNote: 'Approved after credential review.',
      mentorId: 'mentor-1',
      mentorStatus: 'active',
    })

    await renderLearnPage()

    expect(screen.getByRole('link', { name: 'Learning Studio' })).toHaveAttribute('href', '/learn/studio')
    expect(screen.queryByRole('link', { name: 'Trainer verification' })).not.toBeInTheDocument()
  })

  it('keeps the teaching application CTA when trainer verification is suspended', async () => {
    mocks.getMentorApplicationState.mockResolvedValue({
      kind: 'mentor',
      applicationId: '33333333-3333-4333-8333-333333333333',
      status: 'approved',
      submittedAt: '2026-09-14T12:00:00.000Z',
      updatedAt: '2026-09-14T14:00:00.000Z',
      adminReviewNote: 'Access review in progress.',
      mentorId: 'mentor-1',
      mentorStatus: 'suspended',
    })

    await renderLearnPage()

    expect(screen.getByRole('link', { name: 'Trainer verification' })).toHaveAttribute('href', '/learn/teach')
    expect(screen.queryByRole('link', { name: 'Learning Studio' })).not.toBeInTheDocument()
  })

  it('passes normalized search and category filters into the published marketplace query', async () => {
    await renderLearnPage({ category: ' SIRE 2.0 ', search: ' tanker readiness ' })

    expect(mocks.listPublishedCourses).toHaveBeenCalledWith({
      category: 'SIRE 2.0',
      search: 'tanker readiness',
    })
    expect(screen.getByRole('searchbox', { name: 'Search maritime courses' })).toHaveValue('tanker readiness')
    expect(screen.getByRole('combobox', { name: 'Category' })).toHaveValue('SIRE 2.0')
    expect(screen.getByRole('link', { name: 'Clear filters' })).toHaveAttribute('href', '/learn')
  })

  it('filters by category with one dropdown inside the search form on desktop, and a phone-only chip row', async () => {
    await renderLearnPage({ search: 'leadership' })

    const select = screen.getByRole('combobox', { name: 'Category' })
    expect(select).toHaveAttribute('name', 'category')
    expect(select).toHaveValue('')
    expect(select.closest('form')).toBe(screen.getByRole('searchbox', { name: 'Search maritime courses' }).closest('form'))
    expect(select.closest('label')).toHaveClass('max-md:hidden')
    expect(screen.getByRole('option', { name: 'All categories' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Leadership' })).toBeInTheDocument()

    // Phones: the 14 categories as chips (plus "All"), keeping the current search.
    const chips = screen.getByRole('navigation', { name: 'Course categories' })
    expect(chips).toHaveClass('md:hidden')
    expect(within(chips).getAllByRole('link')).toHaveLength(15)
    expect(within(chips).getByRole('link', { name: 'Leadership' })).toHaveAttribute('href', '/learn?search=leadership&category=Leadership')
    expect(within(chips).getByRole('link', { name: 'All' })).toHaveAttribute('aria-current', 'page')
  })

  it('links My learning on phones (chip) and on desktop (hero), with All courses and Teach chips', async () => {
    await renderLearnPage()

    const sections = screen.getByRole('navigation', { name: 'Learning sections' })
    expect(sections).toHaveClass('md:hidden')
    expect(within(sections).getByRole('link', { name: 'My learning' })).toHaveAttribute('href', '/learn/my-learning')
    expect(within(sections).getByRole('link', { name: 'All courses' })).toHaveAttribute('aria-current', 'page')
    expect(within(sections).getByRole('link', { name: 'Teach' })).toHaveAttribute('href', '/learn/teach')

    const desktopLinks = screen.getAllByRole('link', { name: 'My learning' })
    expect(desktopLinks).toHaveLength(2)
    expect(desktopLinks.every((link) => link.getAttribute('href') === '/learn/my-learning')).toBe(true)
  })

  it('points the phone Teach chip at Learning Studio for someone who has it', async () => {
    mocks.listUserOrganizations.mockResolvedValue([{ role: 'lms_manager' }])
    await renderLearnPage()

    const sections = screen.getByRole('navigation', { name: 'Learning sections' })
    expect(within(sections).getByRole('link', { name: 'Studio' })).toHaveAttribute('href', '/learn/studio')
  })

  it('keeps an old ?category= link selected even when the label is not in the standard list', async () => {
    await renderLearnPage({ category: 'Ship Handling' })

    expect(mocks.listPublishedCourses).toHaveBeenCalledWith({ category: 'Ship Handling', search: null })
    expect(screen.getByRole('combobox', { name: 'Category' })).toHaveValue('Ship Handling')
    const chips = screen.getByRole('navigation', { name: 'Course categories' })
    expect(within(chips).getByRole('link', { name: 'Ship Handling' })).toHaveAttribute('aria-current', 'page')
  })

  it('shows a useful no-results state without inventing courses', async () => {
    mocks.listPublishedCourses.mockResolvedValueOnce([])

    await renderLearnPage({ category: 'LNG/LPG' })

    expect(screen.getByText('No published courses match these filters yet.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Clear filters' })).toHaveAttribute('href', '/learn')
    expect(screen.queryByText(course.title)).not.toBeInTheDocument()
  })

  it('lets a visitor who is not signed in browse the catalogue, with Sign in in place of My learning', async () => {
    mocks.requireAwsUser.mockResolvedValue(null)
    await renderLearnPage()

    expect(screen.getByRole('link', { name: new RegExp(course.title) })).toHaveAttribute('href', `/learn/courses/${course.slug}`)
    expect(mocks.getMentorApplicationState).not.toHaveBeenCalled()
    expect(mocks.getAccessContext).not.toHaveBeenCalled()
    expect(mocks.listUserOrganizations).not.toHaveBeenCalled()
    expect(screen.queryByRole('link', { name: 'My learning' })).not.toBeInTheDocument()
    const signIn = screen.getAllByRole('link', { name: 'Sign in' })
    expect(signIn).toHaveLength(2)
    expect(signIn.every((link) => link.getAttribute('href') === '/auth/sign-in')).toBe(true)
    expect(within(screen.getByRole('navigation', { name: 'Learning sections' })).getByRole('link', { name: 'Teach' })).toHaveAttribute('href', '/learn/teach')
  })

  it('describes the catalogue to search engines and share previews', async () => {
    const { metadata } = await import('./page')
    expect(metadata).toMatchObject({
      title: 'Maritime courses',
      alternates: { canonical: '/learn' },
      openGraph: { url: '/learn', title: 'Maritime courses on Sea N Shore' },
      twitter: { card: 'summary_large_image' },
    })
  })

  it('strikes through a card\'s list price only when it sold at that price in the last 90 days (Round H, H7)', async () => {
    const discounted = { ...course, discountPriceMinor: 1_500_000 }
    mocks.listPublishedCourses.mockResolvedValue([discounted])
    await renderLearnPage({ search: 'sire' })
    expect(mocks.listRecentListPriceSales).toHaveBeenCalledWith([course.id])
    expect(screen.getByText('₹15,000')).toBeInTheDocument()
    expect(screen.queryByText('₹20,000')).not.toBeInTheDocument()
    cleanup()

    mocks.listRecentListPriceSales.mockResolvedValueOnce([{ courseId: course.id, planId: 'plan-a', listPriceMinor: 2_000_000, currency: 'INR' }])
    await renderLearnPage({ search: 'sire' })
    expect(screen.getByText('₹20,000').closest('.line-through')).not.toBeNull()
  })

  describe('Incident Investigation row', () => {
    const incident = (n: number) => ({ ...course, id: `incident-${n}`, slug: `incident-${n}`, title: `Example incident ${n}`, category: 'Incident Investigation' })

    it('shows the newest three with See all, and their number of videos and minutes', async () => {
      mocks.listPublishedCourses.mockResolvedValue([incident(5), course, incident(4), incident(3), incident(2)])
      mocks.listCourseVideoFacts.mockResolvedValue(new Map([['incident-5', { videoCount: 2, durationSeconds: 24 * 60 }], ['incident-4', { videoCount: 1, durationSeconds: null }]]))
      await renderLearnPage()

      const row = screen.getByRole('region', { name: 'Incident Investigation' })
      expect(within(row).getAllByRole('article').map((card) => within(card).getAllByRole('link')[0]!.textContent)).toEqual(['Example incident 5', 'Example incident 4', 'Example incident 3'])
      expect(within(row).getByRole('link', { name: 'See all Incident Investigation courses' })).toHaveAttribute('href', '/learn/incident-investigation')
      expect(within(row).getByText('2 videos · 24 min')).toBeInTheDocument()
      expect(within(row).getByText('1 video')).toBeInTheDocument()
      expect(mocks.listCourseVideoFacts).toHaveBeenCalledWith(['incident-5', 'incident-4', 'incident-3', 'incident-2'])
      // They stay in the full list like any other course.
      expect(screen.getAllByText('Example incident 5')).toHaveLength(2)
    })

    it('is hidden when there are none, and while searching or filtering', async () => {
      await renderLearnPage()
      expect(screen.queryByRole('region', { name: 'Incident Investigation' })).not.toBeInTheDocument()
      expect(mocks.listCourseVideoFacts).not.toHaveBeenCalled()
      cleanup()
      mocks.listPublishedCourses.mockResolvedValue([incident(1)])
      await renderLearnPage({ category: 'Incident Investigation' })
      expect(screen.queryByRole('region', { name: 'Incident Investigation' })).not.toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'Example incident 1' })).toBeInTheDocument()
    })

    it('still shows the cards when the video facts cannot be read', async () => {
      mocks.listPublishedCourses.mockResolvedValue([incident(1)])
      mocks.listCourseVideoFacts.mockRejectedValueOnce(new Error('down'))
      await renderLearnPage()
      expect(within(screen.getByRole('region', { name: 'Incident Investigation' })).getByRole('article')).toBeInTheDocument()
    })
  })
})
