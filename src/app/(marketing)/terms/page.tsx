import type { Metadata } from 'next'
import { BUSINESS } from '@/config/business'
import { metaDescription } from '@/lib/seo/meta'
import { loadPlanTrialSettings } from '@/features/billing/trial-offer'
import { TermsContent } from './terms-content'

// Round H (H5): a canonical address and a plain-text search description.
export const metadata: Metadata = {
  title: 'Terms',
  description: metaDescription(`The terms for using ${BUSINESS.brandName}: who can join (18+), zero tolerance for abuse, reporting and blocking, your content, copyright, payments and plans, and our apps.`),
  alternates: { canonical: '/terms' },
}

// Auto-pay free trials (PR 4): the free-trial item depends on the plan_trials_2027 site setting (trials outside India),
// read on every request so an admin's change shows at once. A failed read is the default (switch off).
export const dynamic = 'force-dynamic'

export default async function TermsPage() {
  const trialSettings = await loadPlanTrialSettings()
  return <TermsContent trialSettings={trialSettings} />
}
