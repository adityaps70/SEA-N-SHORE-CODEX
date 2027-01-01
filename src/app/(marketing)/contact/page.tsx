import type { Metadata } from 'next'
import { BUSINESS } from '@/config/business'
import { getGrievanceOfficer } from '@/features/site-settings/queries'
import { listingMessageStart } from '@/features/support/messages'
import { getSupportViewer } from '@/features/support/viewer'
import { metaDescription } from '@/lib/seo/meta'
import { ContactContent } from './contact-content'

// Round H (H5): a canonical address and a plain-text search description.
export const metadata: Metadata = {
  title: 'Contact us',
  description: metaDescription(`Contact ${BUSINESS.brandName}, operated by ${BUSINESS.legalName}, ${BUSINESS.city}.`),
  alternates: { canonical: '/contact' },
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>

/** Round H (H7): the Contact page; the form, address and Grievance Officer are in ContactContent. */
export default async function ContactPage({ searchParams }: { searchParams: SearchParams }) {
  const [viewer, officer, params] = await Promise.all([getSupportViewer(), getGrievanceOfficer(), searchParams])
  return (
    <ContactContent
      viewer={viewer}
      officer={officer}
      topic={typeof params.topic === 'string' ? params.topic : ''}
      message={typeof params.listing === 'string' ? listingMessageStart(params.listing) : ''}
    />
  )
}
