/**
 * The one list of course categories: the Learn filters, Learning Studio, the save check (course-actions.ts) and the
 * mobile API (mobile-api/learn.ts). Which departments a category suits is in ranking/suggestion-weights.ts.
 * No server imports: the Studio form uses it in the browser.
 */
export const INCIDENT_INVESTIGATION_CATEGORY = 'Incident Investigation'
/** The public page of that category. */
export const INCIDENT_INVESTIGATION_PATH = '/learn/incident-investigation'

export const COURSE_CATEGORIES = [
  'Deck',
  'Engine',
  'Tankers',
  'LNG/LPG',
  'Offshore',
  'SIRE 2.0',
  'Safety',
  INCIDENT_INVESTIGATION_CATEGORY,
  'Maritime Law',
  'Leadership',
  'Human Factors',
  'Shore Careers',
  'Mental Health',
  'Exams & Assessments',
] as const

export function isIncidentInvestigation(course: { category: string }) {
  return course.category === INCIDENT_INVESTIGATION_CATEGORY
}
