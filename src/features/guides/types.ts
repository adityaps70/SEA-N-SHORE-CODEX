import type { GuideStatus } from './guide-policy'

/** SEO round 1 (8): a guide as the public pages and the admin editor read it. */
export type Guide = {
  id: string
  slug: string
  title: string
  summary: string
  bodyHtml: string
  coverPath: string | null
  coverAlt: string | null
  relatedJobIds: string[]
  relatedCourseIds: string[]
  status: GuideStatus
  publishedAt: string | null
  createdAt: string
  updatedAt: string
}

export type GuideSummary = Pick<Guide, 'id' | 'slug' | 'title' | 'summary' | 'coverPath' | 'coverAlt' | 'status' | 'publishedAt' | 'updatedAt'>

export type GuideInput = {
  slug: string
  title: string
  summary: string
  bodyHtml: string
  coverPath: string | null
  coverAlt: string | null
  relatedJobIds: string[]
  relatedCourseIds: string[]
}

export type GuideRelatedJob = { id: string; title: string; companyName: string; location: string | null }
export type GuideRelatedCourse = { id: string; slug: string; title: string; publisherName: string }
