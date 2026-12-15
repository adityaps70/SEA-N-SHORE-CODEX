import { TermsContent } from '@/app/(marketing)/terms/terms-content'
import { loadPlanTrialSettings } from '@/features/billing/trial-offer'
import { appViewMetadata } from '@/features/app-view/metadata'

export const metadata = appViewMetadata('Terms')

// Same as /terms: the free-trial item reads the plan_trials_2027 site setting on every request.
export const dynamic = 'force-dynamic'

/** /terms for the store apps' in-app browser: the same Terms, without the site header and footer. */
export default async function AppViewTermsPage() {
  const trialSettings = await loadPlanTrialSettings()
  return <TermsContent trialSettings={trialSettings} />
}
