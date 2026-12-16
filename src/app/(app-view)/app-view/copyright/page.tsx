import { CopyrightContent } from '@/app/(marketing)/copyright/copyright-content'
import { appViewMetadata } from '@/features/app-view/metadata'

export const metadata = appViewMetadata('Copyright & IP')

/** /copyright for the store apps' in-app browser: the same policy, without the site header and footer. */
export default function AppViewCopyrightPage() {
  return <CopyrightContent />
}
