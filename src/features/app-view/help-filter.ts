import type { FaqGroup } from '@/components/marketing/faq/faq-data'
import type { HelpTopic } from '@/app/(marketing)/help/help-data'

/**
 * Help in the app view (/app-view/help): the store apps sell nothing, so they show only the Help topics and questions
 * about free features. Topics and questions about paid plans (Creator Pro, Organization Pro), prices, upgrading,
 * billing, buying courses or tickets, posting jobs, publishing events or courses, and organisation admin tools are
 * left out. /help on the website shows everything.
 *
 * Fail closed: only the ids listed as shown appear. A new FAQ question or topic stays out of the app until it is added
 * to one of the lists below (help-filter.test.ts fails until every id is in exactly one list).
 */

/** FAQ questions (faq-data.ts ids) shown in the app view: free features only. */
export const APP_VIEW_FAQ_IDS = [
  // Joining Sea N Shore
  'who-can-join',
  'register-seafarer',
  'why-join',
  'sign-in',
  // Seafarers & shore professionals
  'is-it-free',
  'maritime-passport',
  'maritime-match',
  'apply',
  // Companies & organizations: finding people and adding an unclaimed company are free
  'find-seafarers',
  'unclaimed',
  // Courses & events: how courses and certificates work (taking a free course)
  'courses',
  // Messages, connections & communities
  'messaging',
  'connections',
  // Account & privacy
  'delete-account',
  'download-data',
  'password-reset',
  'lost-two-step-device',
  'contact',
] as const

/** FAQ questions left out of the app view, and why. */
export const APP_VIEW_EXCLUDED_FAQ_IDS = {
  'register-company': 'organisation registration and admin tools (Manage screen, branding, team roles)',
  'why-register-company': 'Organization Pro and its price',
  'post-job': 'posting jobs (Organization Pro / Creator Pro)',
  team: 'organisation admin tools (roles and permissions)',
  'org-pro': 'Organization Pro and its price',
  'global-partner': 'a business partnership, not an app feature',
  'global-partner-benefits': 'a business partnership, not an app feature',
  'paid-checkout': 'paying for a course or an event ticket',
  sell: 'selling courses and paid events (Creator Pro / Organization Pro)',
  communities: 'starting a community needs Creator Pro or Organization Pro',
  plans: 'paid plans and prices',
  'free-trial': 'the paid-plan free trial and auto-pay',
  renewal: 'paid-plan renewal and billing',
  'plan-ends': 'paid plans',
  refunds: 'refunds for paid courses, tickets and plans',
} as const satisfies Record<string, string>

/** Help topic cards (help-data.ts ids) shown in the app view. */
export const APP_VIEW_HELP_TOPIC_IDS = ['profile', 'jobs', 'your-data', 'newsletter', 'report-content'] as const

/** Help topic cards left out of the app view, and why. */
export const APP_VIEW_EXCLUDED_HELP_TOPIC_IDS = {
  learning: 'opens the course catalogue, where courses are bought',
  plans: 'plans and prices (links to /pricing)',
  refunds: 'refunds for paid courses, tickets and plans',
  'access-after-paying': 'access after paying',
} as const satisfies Record<string, string>

const shownFaqIds: ReadonlySet<string> = new Set(APP_VIEW_FAQ_IDS)
const shownTopicIds: ReadonlySet<string> = new Set(APP_VIEW_HELP_TOPIC_IDS)

/** The FAQ for the app view: only the listed questions, in their usual order; a group left empty is dropped. */
export function appViewFaqGroups(groups: FaqGroup[]): FaqGroup[] {
  return groups
    .map((group) => ({ ...group, items: group.items.filter((item) => shownFaqIds.has(item.id)) }))
    .filter((group) => group.items.length > 0)
}

/** The Help topic cards for the app view: only the listed ones, in their usual order. */
export function appViewHelpTopics(topics: HelpTopic[]): HelpTopic[] {
  return topics.filter((topic) => shownTopicIds.has(topic.id))
}
