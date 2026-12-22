import type { Metadata } from 'next'
import { metaDescription } from '@/lib/seo/meta'
import { CopyrightContent } from './copyright-content'

// Round H (H5): a canonical address and a plain-text search description.
export const metadata: Metadata = {
  title: 'Copyright & IP',
  description: metaDescription('How ownership of content works on Sea N Shore, and how to submit a copyright or IP complaint about specific user-generated content.'),
  alternates: { canonical: '/copyright' },
}

export default function CopyrightPage() {
  return <CopyrightContent />
}
