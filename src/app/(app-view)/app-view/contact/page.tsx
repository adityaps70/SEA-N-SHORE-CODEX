import { ContactContent } from '@/app/(marketing)/contact/contact-content'
import { appViewMetadata } from '@/features/app-view/metadata'
import { getGrievanceOfficer } from '@/features/site-settings/queries'
import { getSupportViewer } from '@/features/support/viewer'

export const metadata = appViewMetadata('Contact us')

type SearchParams = Promise<Record<string, string | string[] | undefined>>

/** /contact for the store apps' in-app browser: the same page and form, without the site header and footer. */
export default async function AppViewContactPage({ searchParams }: { searchParams: SearchParams }) {
  const [viewer, officer, params] = await Promise.all([getSupportViewer(), getGrievanceOfficer(), searchParams])
  return <ContactContent viewer={viewer} officer={officer} topic={typeof params.topic === 'string' ? params.topic : ''} />
}
