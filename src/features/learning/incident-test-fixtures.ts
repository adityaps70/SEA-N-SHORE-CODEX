import type { MarketplaceCourse } from './marketplace-repository'
import type { PublishedIncident } from './incident-repository'

/** Made-up incident data for tests (no real member, no real id). */
export const INCIDENT_ARTICLE_HTML = [
  '<h2>What happened</h2>',
  '<p>At 0412 the engine room fire alarm sounded. The crew mustered at 0415.</p>',
  '<h3>Timeline</h3>',
  '<ul><li>0412 alarm</li><li>0415 muster</li><li>0440 fire out</li></ul>',
  '<h2>Correction to the video</h2>',
  '<p>The video says the vessel was at anchor. The official report says she was alongside.</p>',
  '<h2>What to learn</h2>',
  '<p>Keep fuel lines lagged and check the shields after every overhaul.</p>',
].join('')

export const INCIDENT_COURSE: MarketplaceCourse = {
  id: '11111111-1111-4111-8111-111111111111',
  mentorId: '22222222-2222-4222-8222-222222222222',
  mentorName: 'Sea N Shore',
  slug: 'made-up-engine-room-fire',
  title: 'Made-up engine room fire',
  subtitle: null,
  description: 'A short, made-up intro to an engine room fire, for tests only.',
  category: 'Incident Investigation',
  level: 'all_levels',
  language: 'English',
  thumbnailPath: 'learning/made-up/cover.jpg',
  trailerPath: null,
  learningOutcomes: ['Check the shields on hot surfaces', 'Know when to stop the fuel pumps'],
  requirements: ['Incident type: Engine room fire', 'Date: 4 January 2025', 'Place: Mobile, USA', 'Ship type: Bulk carrier', 'Result: No injuries', 'Source: NTSB MIR-26-08', 'Source link: https://www.ntsb.gov/made-up'],
  targetAudience: [],
  certificateEnabled: false,
  courseFormat: 'recorded',
  accessType: 'free',
  priceMinor: 0,
  currency: 'INR',
  publishedAt: '2026-12-20T08:00:00.000Z',
}

export function madeUpIncident(overrides: Partial<PublishedIncident> = {}): PublishedIncident {
  return {
    course: INCIDENT_COURSE,
    facts: {
      incidentType: 'Engine room fire',
      date: { iso: '2025-01-04', label: '4 January 2025', month: 'January 2025', shortMonth: 'Jan 2025' },
      place: 'Mobile, USA',
      shipType: 'Bulk carrier',
      result: 'No injuries',
      source: 'NTSB MIR-26-08',
      sourceUrl: 'https://www.ntsb.gov/made-up',
    },
    video: {
      id: '33333333-3333-4333-8333-333333333333', title: 'The fire', lessonType: 'video', summary: null, articleBody: null, articleFormat: 'plain',
      assetPath: 'learning/made-up/video.mp4', externalUrl: null, embedKind: null, durationSeconds: 600, isDownloadable: false, captionPath: 'learning/made-up/video.vtt',
    },
    article: {
      id: '44444444-4444-4444-8444-444444444444', title: 'What happened and what to learn', lessonType: 'article', summary: null, articleBody: INCIDENT_ARTICLE_HTML, articleFormat: 'html',
      assetPath: null, externalUrl: null, embedKind: null, durationSeconds: null, isDownloadable: false, captionPath: null,
    },
    quiz: { lessonId: '55555555-5555-4555-8555-555555555555', title: 'Quiz' },
    ...overrides,
  }
}
