import { describe, expect, it } from 'vitest'
import { guidePlainText, guideReadingMinutes, sanitizeGuideHtml } from './guide-html'
import { formatGuideDate, guideCoverMime, guideSlugFrom, isGuideCoverPath, isGuideSlug, parseRelatedLinks } from './guide-policy'
import { guideJsonLd, guideMetadata } from './guide-seo'
import type { Guide } from './types'

const JOB = '0b9a4a52-6f0e-4d7c-9b39-2f8f3a1c5e10'
const COVER = 'site/guides/5f1c1b52-3f0e-4d7c-9b39-2f8f3a1c5e10.webp'

describe('guide addresses (SEO round 1, item 8)', () => {
  it('makes a readable slug from a title', () => {
    expect(guideSlugFrom('How to renew your CoC (2027)')).toBe('how-to-renew-your-coc-2027')
    expect(guideSlugFrom('  Café — Sign-on   checklist!  ')).toBe('cafe-sign-on-checklist')
    expect(guideSlugFrom('x'.repeat(150))).toHaveLength(100)
    expect(isGuideSlug('how-to-renew-your-coc')).toBe(true)
    for (const bad of ['How-To', 'two--dashes', '-start', 'end-', 'with space', '']) expect(isGuideSlug(bad)).toBe(false)
  })

  it('accepts only cover paths the upload step makes', () => {
    expect(isGuideCoverPath(COVER)).toBe(true)
    expect(guideCoverMime(COVER)).toBe('image/webp')
    for (const bad of ['site/about/5f1c1b52-3f0e-4d7c-9b39-2f8f3a1c5e10.webp', 'site/guides/../secret.png', 'site/guides/abc.gif']) {
      expect(isGuideCoverPath(bad)).toBe(false)
    }
  })

  it('reads related job and course links in any of the usual forms', () => {
    const parsed = parseRelatedLinks([
      `https://seanshore.in/jobs/${JOB}`,
      `/jobs/${JOB.toUpperCase()}`,
      'https://seanshore.in/learn/courses/sire-2-readiness',
      'bridge-resource-management',
      '',
      'https://example.com/some page',
      'not a link at all',
    ].join('\n'))
    expect(parsed.jobIds).toEqual([JOB])
    expect(parsed.courseSlugs).toEqual(['sire-2-readiness', 'bridge-resource-management'])
    expect(parsed.unreadable).toEqual(['https://example.com/some page', 'not a link at all'])
  })

  it('formats dates in Indian time', () => {
    expect(formatGuideDate('2026-12-08T20:00:00.000Z')).toBe('9 Dec 2026')
    expect(formatGuideDate(null)).toBeNull()
    expect(formatGuideDate('nonsense')).toBeNull()
  })
})

describe('guide article HTML', () => {
  it('keeps the allowed formatting and drops everything else', () => {
    const html = sanitizeGuideHtml(
      '<h1>Main</h1><h4>Small</h4><p onclick="x()" class="a" style="color:red">Text <strong>bold</strong><img src="x.png"></p>'
      + '<script>alert(1)</script><iframe src="https://evil.example"></iframe><a href="javascript:alert(1)">bad</a>',
      'seanshore.in',
    )
    expect(html).toBe('<h2>Main</h2><h3>Small</h3><p>Text <strong>bold</strong></p><a>bad</a>')
  })

  it('opens outside links in a new tab without passing ranking, and keeps own links followed', () => {
    const html = sanitizeGuideHtml(
      '<p><a href="https://www.dgshipping.gov.in/">DG Shipping</a> <a href="/jobs">Jobs</a> <a href="https://seanshore.in/learn">Learn</a></p>',
      'seanshore.in',
    )
    expect(html).toContain('<a href="https://www.dgshipping.gov.in/" target="_blank" rel="noopener noreferrer nofollow">DG Shipping</a>')
    expect(html).toContain('<a href="/jobs">Jobs</a>')
    expect(html).toContain('<a href="https://seanshore.in/learn">Learn</a>')
  })

  it('counts reading time from the words', () => {
    const body = `<p>${'word '.repeat(660)}</p>`
    expect(guidePlainText('<p>Hello <b>sea</b></p><p>and shore</p>')).toBe('Hello seaand shore')
    expect(guideReadingMinutes(body)).toBe(3)
    expect(guideReadingMinutes('')).toBe(1)
  })
})

describe('guide search data', () => {
  const guide: Guide = {
    id: '1b9a4a52-6f0e-4d7c-9b39-2f8f3a1c5e10',
    slug: 'how-to-renew-your-coc',
    title: 'How to renew your CoC in India',
    summary: 'Documents, sea service and the DG Shipping steps to renew a Certificate of Competency.',
    bodyHtml: '<p>Body</p>',
    coverPath: COVER,
    coverAlt: 'A ship’s bridge',
    relatedJobIds: [],
    relatedCourseIds: [],
    status: 'published',
    publishedAt: '2026-12-01T00:00:00.000Z',
    createdAt: '2026-11-30T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
  }

  it('is an Article by the Sea N Shore team with its cover, dates and address', () => {
    const data = guideJsonLd(guide, 'https://seanshore.in', '/cdn/guides/cover.webp')
    expect(data).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: guide.title,
      url: 'https://seanshore.in/guides/how-to-renew-your-coc',
      mainEntityOfPage: { '@type': 'WebPage', '@id': 'https://seanshore.in/guides/how-to-renew-your-coc' },
      image: ['https://seanshore.in/cdn/guides/cover.webp'],
      datePublished: '2026-12-01T00:00:00.000Z',
      dateModified: '2026-12-05T00:00:00.000Z',
      author: { '@type': 'Organization', name: 'Sea N Shore' },
      publisher: { '@type': 'Organization', name: 'Sea N Shore', logo: { '@type': 'ImageObject' } },
    })
    expect(guideJsonLd({ ...guide, coverPath: null }, 'https://seanshore.in', null)).not.toHaveProperty('image')
  })

  it('has a canonical address, the summary as description and an article share card', () => {
    const metadata = guideMetadata(guide, 'https://cdn.example/cover.webp')
    expect(metadata.alternates?.canonical).toBe('/guides/how-to-renew-your-coc')
    expect(metadata.description).toBe(guide.summary)
    expect(metadata.openGraph).toMatchObject({ type: 'article' })
    expect(JSON.stringify(metadata.openGraph)).toContain('https://cdn.example/cover.webp')
  })
})
