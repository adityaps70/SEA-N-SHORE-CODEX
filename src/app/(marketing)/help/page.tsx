import type { Metadata } from 'next'
import { metaDescription } from '@/lib/seo/meta'
import { HelpContent } from './help-content'
import { HELP_TOPICS, helpFaqGroups } from './help-data'

// Round H (H5): a canonical address and a plain-text search description.
export const metadata: Metadata = {
  title: 'Help',
  description: metaDescription('Help and frequently asked questions about Sea N Shore: membership, jobs, company pages, courses, events, payments and your account.'),
  alternates: { canonical: '/help' },
}
// The FAQ mentions Google sign-in only when it is switched on at runtime.
export const dynamic = 'force-dynamic'

export default function HelpPage() {
  return <HelpContent groups={helpFaqGroups()} topics={HELP_TOPICS} />
}
