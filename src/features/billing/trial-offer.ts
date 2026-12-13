import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'
import { profileCountryRepository } from '@/features/countries/profile-country-repository'
import { siteSettingsRepository } from '@/features/site-settings/repository'
import { SITE_SETTING_DEFAULTS, type PlanTrials2027 } from '@/features/site-settings/schemas'
import type { BillingSubject } from './plans'
import { subscriptionRepository, type SubjectBilling, type SubscriptionRepository } from './subscription-repository'
import { memberOutsideIndia, organizationOutsideIndia } from './trial-region'
import { trialOffer, type TrialOffer } from './trials'

/**
 * Auto-pay free trials (owner, 10 Dec): the server-side reads behind trialOffer (trials.ts). Server only. Every read
 * fails safe: a settings read error is the default (nobody early, nothing outside India, no test length), and a
 * country read error counts as India.
 */

type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

export type PlanTrialSettings = PlanTrials2027

/** The plan_trials_2027 site setting, or its defaults when it cannot be read. */
export async function loadPlanTrialSettings(read: () => Promise<PlanTrials2027> = () => siteSettingsRepository.get('plan_trials_2027')): Promise<PlanTrials2027> {
  try {
    return await read()
  } catch {
    return SITE_SETTING_DEFAULTS.plan_trials_2027
  }
}

/**
 * Is this member / organization outside India for the auto-pay trial? Creator Pro: the member's own countries
 * (residence or nationality India, or neither known: India). Organization Pro: public.companies.country (India or not
 * known: India). Any read error: India.
 */
export function createSubjectRegionLoader(deps: {
  getOwnCountries?: (profileId: string) => Promise<{ countryOfResidence: string | null; nationality: string | null } | null>
  query?: Query
} = {}) {
  const getOwnCountries = deps.getOwnCountries ?? ((profileId: string) => profileCountryRepository.getOwnCountries(profileId))
  const query: Query = deps.query ?? ((text, values) => databaseQuery<QueryResultRow>(text, values))
  return async function subjectOutsideIndia(subject: BillingSubject): Promise<boolean> {
    try {
      if (subject.kind === 'profile') return memberOutsideIndia(await getOwnCountries(subject.profileId))
      const rows = await query(`select country from public.companies where id = $1::uuid limit 1`, [subject.companyId])
      const country = rows[0]?.country
      return organizationOutsideIndia(typeof country === 'string' ? country : null)
    } catch {
      return false
    }
  }
}

export const subjectOutsideIndia = createSubjectRegionLoader()

export type TrialOfferView = {
  offer: TrialOffer
  /** The 48-hour refund exception switch (stored only; later PRs word it). */
  refundWindow48h: boolean
}

/**
 * Which free trial the billing page offers this member / organization now. Pass `billing` when the page has already
 * read it (getSubjectBilling), so nothing is read twice.
 */
export async function loadTrialOffer(subject: BillingSubject, deps: {
  now?: Date
  billing?: Pick<SubjectBilling, 'trial' | 'access' | 'accessIsCurrent'>
  repository?: Pick<SubscriptionRepository, 'getSubjectBilling'>
  settings?: () => Promise<PlanTrials2027>
  outsideIndia?: (subject: BillingSubject) => Promise<boolean>
} = {}): Promise<TrialOfferView> {
  const now = deps.now ?? new Date()
  const repository = deps.repository ?? subscriptionRepository
  const [billing, settings, outsideIndia] = await Promise.all([
    deps.billing ?? repository.getSubjectBilling(subject, now),
    loadPlanTrialSettings(deps.settings),
    (deps.outsideIndia ?? subjectOutsideIndia)(subject).catch(() => false),
  ])
  const offer = trialOffer({
    subject,
    now,
    settings,
    outsideIndia,
    trial: billing.trial,
    currentAccess: billing.accessIsCurrent ? billing.access : null,
  })
  return { offer, refundWindow48h: settings.refundWindow48h }
}
