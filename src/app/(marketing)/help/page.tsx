import type { Metadata } from 'next'
import { metaDescription } from '@/lib/seo/meta'
import { HELP_VIDEO_SLOTS, configuredHelpVideos, withHelpVideoLinks } from '@/features/help/how-to-videos'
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
  // How-to videos: only slots with an uploaded video are shown; with none, the section and the FAQ links stay hidden.
  // Website only: the app view (/app-view/help) passes no videos.
  const videos = configuredHelpVideos(HELP_VIDEO_SLOTS)
  return <HelpContent groups={withHelpVideoLinks(helpFaqGroups(), videos)} topics={HELP_TOPICS} videos={videos} />
}
