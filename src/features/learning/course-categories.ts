/**
 * The one list of course categories: Learning Studio, the save check (course-actions.ts) and, without Incident
 * Investigation, the public Learn filters and the mobile API (mobile-api/learn.ts). Which departments a category suits
 * is in ranking/suggestion-weights.ts. No server imports: the Studio form uses it in the browser.
 */
export const INCIDENT_INVESTIGATION_CATEGORY = 'Incident Investigation'
/** The old public page of that category (#896); it now redirects permanently to INCIDENTS_PATH (next.config.ts). */
export const INCIDENT_INVESTIGATION_PATH = '/learn/incident-investigation'

/**
 * Incidents (owner, 26 Dec): a course in the Incident Investigation category is an incident, shown in Learn as its own
 * thing (/learn/incidents), never as a course. New incidents are still posted in Learning Studio with that category.
 */
export const INCIDENTS_PATH = '/learn/incidents'

export function incidentPath(slug: string) {
  return `${INCIDENTS_PATH}/${slug}`
}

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

/** The categories the public course filters offer (website and app): every course category but incidents. */
export const PUBLIC_COURSE_CATEGORIES = COURSE_CATEGORIES.filter((category) => category !== INCIDENT_INVESTIGATION_CATEGORY)

export function isIncidentInvestigation(course: { category: string }) {
  return course.category === INCIDENT_INVESTIGATION_CATEGORY
}

/** SQL: the course row (by alias) is an incident. The category is a fixed constant, so it is safe inline. */
export function incidentCourseSql(alias = 'course') {
  return `${alias}.category = '${INCIDENT_INVESTIGATION_CATEGORY}'`
}

/** SQL: the course row (by alias) is not an incident (a null category counts as not an incident). */
export function notIncidentCourseSql(alias = 'course') {
  return `${alias}.category is distinct from '${INCIDENT_INVESTIGATION_CATEGORY}'`
}
