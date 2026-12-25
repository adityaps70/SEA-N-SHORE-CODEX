import type { Metadata } from 'next'
import { redirect, notFound } from 'next/navigation'
import { ListingForm } from '@/features/opportunities/components/listing-form'
import { createListingAction } from '@/features/opportunities/listing-actions'
import { listingRepository } from '@/features/opportunities/listing-repository'
import { loadOrganizationOpportunities, OrganizationOpportunitiesFrame } from '@/features/opportunities/organization-page'
import { organizationOpportunitiesHref } from '@/features/opportunities/paths'
import type { ListingContent } from '@/features/opportunities/schemas'
import { BUSINESS_COPY } from '@/features/opportunities/wording'

export const metadata: Metadata = { title: 'New listing', robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

const EMPTY: ListingContent = {
  opportunityType: 'franchise', title: '', summary: '', sector: '', regions: [], contactProfileId: null, trackRecord: '', partnerGets: '',
  joiningFeeFrom: null, joiningFeeTo: null, setupCostFrom: null, setupCostTo: null, yearlyCostFrom: null, yearlyCostTo: null,
  moneyNote: '', earningsModel: '', launchSteps: '', cin: null, llpin: null, gstin: null, registrationType: null, registrationNumber: null,
  notAnOfferConfirmed: false,
}

export default async function NewOpportunityListingPage({ params }: { params: Promise<{ slug: string }> }) {
  const loaded = await loadOrganizationOpportunities((await params).slug)
  if (!loaded.manager) notFound()
  const { workspace, user, ready } = loaded
  if (!ready) redirect(organizationOpportunitiesHref(workspace.slug))
  const [contacts, everyRegistration] = await Promise.all([
    listingRepository.listContactOptions(user.id, workspace.id),
    listingRepository.acceptsEveryRegistration(),
  ])

  return (
    <OrganizationOpportunitiesFrame loaded={loaded}>
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-navy-950">New listing</h1>
        <p className="mt-1 max-w-2xl text-sm leading-6 text-muted">{BUSINESS_COPY.emptyText}</p>
      </div>
      <ListingForm
        action={createListingAction.bind(null, { companyId: workspace.id, slug: workspace.slug })}
        content={{ ...EMPTY, contactProfileId: contacts.some((entry) => entry.id === user.id) ? user.id : null }}
        everyRegistration={everyRegistration}
        contacts={contacts}
        certificate={<p className="text-sm text-muted">{BUSINESS_COPY.saveFirstCertificate}</p>}
        hasCertificate={false}
        documents={<p className="text-sm text-muted">{BUSINESS_COPY.saveFirst}</p>}
        isDraft={false}
      />
    </OrganizationOpportunitiesFrame>
  )
}
