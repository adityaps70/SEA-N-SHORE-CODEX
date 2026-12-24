import { COUNTRY_OPTIONS } from '@/features/countries/catalog'
import { PERSONA_LABELS, PERSONAS, PROFILE_INTENT_LABELS, PROFILE_INTENTS } from '@/features/profiles/persona'
import {
  CADET_COURSES,
  CADET_STAGES,
  OTHER_ROLE_TEXT_MAX,
  ROLE_DEPARTMENTS,
  departmentsFor,
  personaPicksRole,
  rolesFor,
} from '@/features/roles/taxonomy'
import type { MobileOnboardingOptions } from './onboarding'

/**
 * The choices the website's onboarding form offers (features/profiles/components/onboarding-form.tsx and the role
 * picker, features/roles/components/profile-role-fields.tsx), from the same lists. The rank list is the live one
 * (added ranks included, hidden ones left out), so call it after the role catalog is loaded.
 */
export function onboardingOptions(): MobileOnboardingOptions {
  return {
    personas: PERSONAS.map((key) => ({ key, label: PERSONA_LABELS[key], picksRole: personaPicksRole(key) })),
    intents: PROFILE_INTENTS.map((key) => ({ key, label: PROFILE_INTENT_LABELS[key] })),
    departmentsByPersona: Object.fromEntries(PERSONAS.map((persona) => [persona, departmentsFor(persona).map((department) => department.key)])),
    departments: ROLE_DEPARTMENTS.map((department) => ({
      key: department.key,
      label: department.label,
      domain: department.domain,
      roles: rolesFor(department.key).map((role) => ({ key: role.key, label: role.label, other: Boolean(role.other) })),
    })),
    cadetStages: CADET_STAGES.map((stage) => ({ key: stage.key, label: stage.label })),
    cadetCourses: CADET_COURSES.map((course) => ({ key: course.key, label: course.label })),
    countries: [...COUNTRY_OPTIONS],
    contactVisibilities: ['private', 'members', 'public'],
    otherRoleTextMax: OTHER_ROLE_TEXT_MAX,
  }
}
