import type { Metadata } from 'next'
import { BUSINESS } from '@/config/business'
import { metaDescription } from '@/lib/seo/meta'
import { PrivacyContent } from './privacy-content'

// Round H (H5): a canonical address and a plain-text search description.
export const metadata: Metadata = {
  title: 'Privacy',
  description: metaDescription(`How ${BUSINESS.brandName} uses account and profile information on the website and in our apps, how payments are processed, and how to make a privacy request.`),
  alternates: { canonical: '/privacy' },
}

export default function PrivacyPage() {
  return <PrivacyContent />
}
