import { formatCourseDuration } from './course-duration'

/** How many videos a course has and how long they run together (null when any video has no known length). */
export type CourseVideoFacts = { videoCount: number; durationSeconds: number | null }

/** "2 videos · 24 min"; only the number when a length is not known, null when there are no videos. */
export function courseVideoLabel(facts: CourseVideoFacts | null | undefined) {
  if (!facts?.videoCount) return null
  const count = `${facts.videoCount} ${facts.videoCount === 1 ? 'video' : 'videos'}`
  const duration = formatCourseDuration(facts.durationSeconds)
  return duration ? `${count} · ${duration}` : count
}
