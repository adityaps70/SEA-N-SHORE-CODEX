import { signedIncidentCaptionUrl } from '@/features/learning/incident-caption-link'
import { incidentRepository } from '@/features/learning/incident-repository'
import { learnerQuizRepository } from '@/features/learning/learner-quiz-repository'
import { courseVideoSource } from '@/features/learning/lesson-media-source'
import { createMediaReadUrl } from '@/lib/aws/storage'
import { cdnImageSrc } from '@/lib/media-cdn/media-cdn'
import { siteOrigin } from '@/lib/site-url'
import { createMobileIncidents } from './incidents'

/** Incidents (26 Dec): the website's own incident reads; the member's quiz with the id of the member behind the token. */
export const mobileIncidents = createMobileIncidents({
  listIncidentCards: () => incidentRepository.listIncidentCards(),
  getPublishedIncident: (slug) => incidentRepository.getPublishedIncident(slug),
  cardsFor: (courses) => incidentRepository.cardsFor(courses),
  // A signed-in member (the route checks the Bearer token): the windowed read URL the website's incident page uses.
  videoSource: (assetPath) => courseVideoSource(assetPath, 'preview'),
  // Members only: a one-hour signed captions address, as the player cannot send the Bearer token for a track.
  captionsUrl: (lessonId, origin) => signedIncidentCaptionUrl(lessonId, origin),
  readUrl: async (path, imageWidth) => (imageWidth ? cdnImageSrc(path, imageWidth) : null) ?? createMediaReadUrl(path),
  getQuiz: (learnerId, slug, lessonId) => learnerQuizRepository.getQuizForLearner(learnerId, slug, lessonId),
  siteOrigin,
})
