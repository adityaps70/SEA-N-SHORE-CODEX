import { describe, expect, it } from 'vitest'
import { courseJsonLd, courseMetaDescription, courseWorkload } from './course-seo'
import type { MarketplaceCourse } from './marketplace-repository'

describe('course meta descriptions', () => {
  it('prefers the subtitle and falls back to the description', () => {
    expect(courseMetaDescription({ subtitle: 'Practical inspection readiness', description: 'A longer description.' })).toBe('Practical inspection readiness')
    expect(courseMetaDescription({ subtitle: '   ', description: 'A practical\nmaritime course.' })).toBe('A practical maritime course.')
    expect(courseMetaDescription({ subtitle: null, description: 'A practical maritime course.' })).toBe('A practical maritime course.')
  })

  it('cuts a long description at a word, within 160 characters', () => {
    const description = courseMetaDescription({ subtitle: null, description: 'Evidence-led SIRE 2.0 preparation for officers and superintendents, with onboard drills. '.repeat(4) })
    expect(description.length).toBeLessThanOrEqual(160)
    expect(description.length).toBeGreaterThanOrEqual(120)
    expect(description.endsWith('…')).toBe(true)
  })

  it('strips Markdown markers and emoji (Round H, H5)', () => {
    const description = courseMetaDescription({
      subtitle: null,
      description: '## SIRE 2.0 🚢\n\n**Get ready** for your _next_ inspection ✅\n\n- Human factors\n- [Photo evidence](https://example.com)',
    })
    expect(description).toBe('SIRE 2.0 Get ready for your next inspection Human factors Photo evidence')
    // A subtitle with nothing left once emoji are removed falls back to the description.
    expect(courseMetaDescription({ subtitle: '🚢⚓', description: 'A practical maritime course.' })).toBe('A practical maritime course.')
  })
})

describe('course structured data (SEO round 1)', () => {
  const course: MarketplaceCourse = {
    id: 'course-1', mentorId: 'mentor-1', mentorName: 'Example Academy', slug: 'sire-2-readiness', title: 'SIRE 2.0 readiness',
    subtitle: 'Practical inspection readiness', description: 'A practical maritime course.', category: 'Vetting', level: 'intermediate',
    language: 'en', thumbnailPath: null, trailerPath: null, learningOutcomes: [], requirements: [], targetAudience: [], certificateEnabled: true,
    courseFormat: 'recorded', accessType: 'free', priceMinor: 0, currency: 'INR', publishedAt: '2026-10-01T00:00:00.000Z',
  }

  it('writes the course length as an ISO 8601 duration, rounded up to a minute', () => {
    expect(courseWorkload(19_800)).toBe('PT5H30M')
    expect(courseWorkload(7_200)).toBe('PT2H')
    expect(courseWorkload(45 * 60 + 1)).toBe('PT46M')
    expect(courseWorkload(0)).toBeNull()
    expect(courseWorkload(Number.NaN)).toBeNull()
  })

  it('gives the course instance its workload, and leaves it out when the length is unknown', () => {
    expect(courseJsonLd(course, null, null, 19_800).hasCourseInstance).toEqual({ '@type': 'CourseInstance', courseMode: 'Online', courseWorkload: 'PT5H30M' })
    expect(courseJsonLd(course, null).hasCourseInstance).toEqual({ '@type': 'CourseInstance', courseMode: 'Online' })
  })
})
