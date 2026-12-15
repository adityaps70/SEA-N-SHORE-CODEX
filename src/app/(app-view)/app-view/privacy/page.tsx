import { PrivacyContent } from '@/app/(marketing)/privacy/privacy-content'
import { appViewMetadata } from '@/features/app-view/metadata'

export const metadata = appViewMetadata('Privacy')

/** /privacy for the store apps' in-app browser: the same Privacy Policy, without the site header and footer. */
export default function AppViewPrivacyPage() {
  return <PrivacyContent />
}
