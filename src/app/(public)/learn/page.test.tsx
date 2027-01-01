import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MarketplaceCourse } from '@/features/learning/marketplace-repository'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  getMentorApplicationState: vi.fn(),
  getAccessContext: vi.fn(),
  listUserOrganizations: vi.fn(),
  listPublishedCourses: vi.fn(),
  listPublishedIncidents: vi.fn(async () => [] as unknown[]),
  permanentRedirect: vi.fn((path: string) => { throw new Error(`NEXT_REDIRECT ${path}`) }),
  listRecentListPriceSales: vi.fn(async () => [] as unknown[]),
  listCourseVideoFacts: vi.fn(async () => new Map<string, unknown>()),
}))

vi.mock('@/features/learning/course-page-repository', () => ({
  coursePageRepository: { listRecentListPriceSales: mocks.listRecentListPriceSales, listCourseVideoFacts: mocks.listCourseVideoFacts },
}))

vi.mock('@/features/auth/queries', () => ({ getVerifiedUser: mocks.requireAwsUser }))
vi.mock('next/navigation', () => ({ permanentRedirect: mocks.permanentRedirect }))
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
      listPublishedIncidents: mocks.listPublishedIncidents,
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
  tab?: string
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
    mocks.listPublishedIncidents.mockResolvedValue([])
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

    // Phones: the 13 public categories as chips (plus "All"), keeping the current search. Incidents are not one.
    const chips = screen.getByRole('navigation', { name: 'Course categories' })
    expect(chips).toHaveClass('md:hidden')
    expect(within(chips).getAllByRole('link')).toHaveLength(14)
    expect(within(chips).getByRole('link', { name: 'Leadership' })).toHaveAttribute('href', '/learn?search=leadership&category=Leadership')
    expect(within(chips).getByRole('link', { name: 'All' })).toHaveAttribute('aria-current', 'page')
  })

  it('has pill tabs All, Incident Investigation, Courses and My learning (owner, 26 Dec), with Teach on phones and My learning in the hero', async () => {
    await renderLearnPage()

    const sections = screen.getByRole('navigation', { name: 'Learning sections' })
    expect(within(sections).getAllByRole('link').map((link) => link.textContent?.trim())).toEqual(['All', 'Incident Investigation', 'Courses', 'My learning', 'Teach'])
    expect(within(sections).getByRole('link', { name: 'All' })).toHaveAttribute('aria-current', 'page')
    expect(within(sections).getByRole('link', { name: 'All' })).toHaveClass('!bg-navy-950')
    expect(within(sections).getByRole('link', { name: 'Incident Investigation' })).toHaveAttribute('href', '/learn?tab=incidents')
    expect(within(sections).getByRole('link', { name: 'Courses' })).toHaveAttribute('href', '/learn?tab=courses')
    expect(within(sections).getByRole('link', { name: 'My learning' })).toHaveAttribute('href', '/learn/my-learning')
    expect(within(sections).getByRole('link', { name: 'Teach' })).toHaveClass('md:hidden')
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
    // The My learning tab asks them to sign in first, then returns there.
    const sections = screen.getByRole('navigation', { name: 'Learning sections' })
    expect(within(sections).getByRole('link', { name: 'My learning' })).toHaveAttribute('href', '/auth/sign-in?next=%2Flearn%2Fmy-learning')
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/auth/sign-in')
    expect(within(sections).getByRole('link', { name: 'Teach' })).toHaveAttribute('href', '/learn/teach')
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

  describe('Incidents (owner, 26 Dec)', () => {
    const incident = (n: number, extra: Partial<MarketplaceCourse> = {}): MarketplaceCourse => ({
      ...course,
      id: `incident-${n}`,
      slug: `incident-${n}`,
      title: `Example incident ${n}`,
      category: 'Incident Investigation',
      requirements: ['Incident type: Collision', 'Place: Houston, USA', 'Date: 19 July 2024'],
      ...extra,
    })
    const realCourses = (count: number) => Array.from({ length: count }, (_, index) => ({ ...course, id: `course-${index}`, slug: `course-${index}`, title: `Real course ${index}` }))

    it('shows an Incident Investigation section above the courses with the newest four as small cards, then See all', async () => {
      mocks.listPublishedIncidents.mockResolvedValue([incident(5), incident(4), incident(3), incident(2), incident(1)])
      mocks.listCourseVideoFacts.mockResolvedValue(new Map([['incident-5', { videoCount: 1, durationSeconds: 10 * 60 }]]))
      await renderLearnPage()

      const section = screen.getByRole('region', { name: 'Incident Investigation' })
      expect(within(section).getByText('Real incidents at sea, told in a few minutes.')).toBeInTheDocument()
      expect(within(section).getByRole('link', { name: 'See all of Incident Investigation' })).toHaveAttribute('href', '/learn/incidents')
      const cards = within(section).getAllByRole('article')
      expect(cards).toHaveLength(4)
      expect(cards.map((card) => within(card).getByRole('heading').textContent)).toEqual(['Example incident 5', 'Example incident 4', 'Example incident 3', 'Example incident 2'])
      const first = within(cards[0]!).getByRole('link')
      expect(first).toHaveAttribute('href', '/learn/incidents/incident-5')
      expect(within(first).getByText('10 min')).toBeInTheDocument()
      expect(within(first).getByText('Collision')).toBeInTheDocument()
      expect(within(first).getByText('Houston, Jul 2024')).toBeInTheDocument()
      // No old "Incidents" heading, tab, link or label left anywhere on the page.
      const page = document.body.cloneNode(true) as HTMLElement
      page.querySelectorAll('script').forEach((script) => script.remove())
      const labels = [...page.querySelectorAll('*')].map((element) => element.getAttribute('aria-label') ?? '').join(' ')
      expect(`${page.textContent} ${labels}`).not.toMatch(/\bIncidents\b|\bIncident\b(?! Investigation)/)
      // Above the courses.
      const courses = screen.getByRole('heading', { name: 'Published maritime courses' })
      expect(section.compareDocumentPosition(courses) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })

    it('shows the section with only one incident, and none at all (never an empty box) when there are none', async () => {
      mocks.listPublishedIncidents.mockResolvedValue([incident(1)])
      await renderLearnPage()
      expect(within(screen.getByRole('region', { name: 'Incident Investigation' })).getAllByRole('article')).toHaveLength(1)
      cleanup()
      mocks.listPublishedIncidents.mockResolvedValue([])
      await renderLearnPage()
      expect(screen.queryByRole('region', { name: 'Incident Investigation' })).not.toBeInTheDocument()
    })

    it('never counts incidents as courses: "8 courses", not 10, also for the empty search /learn?search=&category=', async () => {
      // Whatever a query returns, incidents are never in the course list or its count.
      mocks.listPublishedCourses.mockResolvedValue([...realCourses(8), incident(1), incident(2)])
      mocks.listPublishedIncidents.mockResolvedValue([incident(1), incident(2)])
      for (const search of [{}, { search: '', category: '' }]) {
        await renderLearnPage(search)
        const heading = screen.getByRole('heading', { name: 'Published maritime courses' })
        const list = heading.closest('section')!
        expect(within(list).getByText('8 courses')).toBeInTheDocument()
        expect(within(list).queryByText(/Example incident/)).not.toBeInTheDocument()
        expect(within(list).getAllByRole('article')).toHaveLength(8)
        cleanup()
      }
      expect(mocks.listPublishedCourses).toHaveBeenLastCalledWith({ category: null, search: null })
    })

    it('keeps incidents out of a search and a category filter of the course list; a search also looks through incidents', async () => {
      mocks.listPublishedCourses.mockResolvedValue([course, incident(1)])
      mocks.listPublishedIncidents.mockResolvedValue([incident(1)])
      await renderLearnPage({ search: 'collision' })
      const list = screen.getByRole('heading', { name: 'Courses matching your filters' }).closest('section')!
      expect(within(list).getByText('1 course')).toBeInTheDocument()
      expect(mocks.listPublishedIncidents).toHaveBeenCalledWith({ search: 'collision' })
      expect(within(screen.getByRole('region', { name: 'Incident Investigation' })).getByText('Example incident 1')).toBeInTheDocument()
      cleanup()

      await renderLearnPage({ category: 'SIRE 2.0' })
      expect(screen.queryByRole('region', { name: 'Incident Investigation' })).not.toBeInTheDocument()
      expect(screen.getByRole('heading', { name: 'Courses matching your filters' }).closest('section')!).toHaveTextContent('1 course')
    })

    it('leaves "Incident Investigation" out of the public course filters, and sends an old ?category= link to /learn/incidents (named test 4, public half)', async () => {
      await renderLearnPage()
      expect(within(screen.getByRole('combobox', { name: 'Category' })).queryByRole('option', { name: 'Incident Investigation' })).not.toBeInTheDocument()
      expect(within(screen.getByRole('navigation', { name: 'Course categories' })).queryByRole('link', { name: 'Incident Investigation' })).not.toBeInTheDocument()
      cleanup()
      await expect(renderLearnPage({ category: 'Incident Investigation' })).rejects.toThrow('NEXT_REDIRECT /learn/incidents')
      expect(mocks.permanentRedirect).toHaveBeenCalledWith('/learn/incidents')
    })

    it('never puts an incident in Recommended for you', async () => {
      const recommended = await import('@/features/ranking/course-suggestions')
      const spy = vi.spyOn(recommended, 'getRecommendedCourses').mockResolvedValue([{ course: incident(1), reason: 'For your rank' }, { course, reason: 'For your rank' }] as never)
      await renderLearnPage()
      const row = screen.getByRole('heading', { name: 'Recommended for you' }).closest('section')!
      expect(within(row).queryByText('Example incident 1')).not.toBeInTheDocument()
      expect(within(row).getByText(course.title)).toBeInTheDocument()
      spy.mockRestore()
    })

    it('the Incident Investigation tab shows every incident in a grid and no courses; the Courses tab no incidents', async () => {
      mocks.listPublishedIncidents.mockResolvedValue([incident(5), incident(4), incident(3), incident(2), incident(1)])
      await renderLearnPage({ tab: 'incidents' })
      const section = screen.getByRole('region', { name: 'Incident Investigation' })
      expect(within(section).getAllByRole('article')).toHaveLength(5)
      expect(screen.queryByRole('heading', { name: 'Published maritime courses' })).not.toBeInTheDocument()
      expect(mocks.listPublishedCourses).not.toHaveBeenCalled()
      expect(within(screen.getByRole('navigation', { name: 'Learning sections' })).getByRole('link', { name: 'Incident Investigation' })).toHaveAttribute('aria-current', 'page')
      cleanup()

      await renderLearnPage({ tab: 'courses' })
      expect(screen.queryByRole('region', { name: 'Incident Investigation' })).not.toBeInTheDocument()
      expect(screen.getByRole('heading', { name: 'Published maritime courses' })).toBeInTheDocument()
    })
  })
})
