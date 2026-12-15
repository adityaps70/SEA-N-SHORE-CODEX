import { HelpContent } from '@/app/(marketing)/help/help-content'
import { HELP_TOPICS, helpFaqGroups } from '@/app/(marketing)/help/help-data'
import { appViewFaqGroups, appViewHelpTopics } from '@/features/app-view/help-filter'
import { appViewMetadata } from '@/features/app-view/metadata'

export const metadata = appViewMetadata('Help')
// Same as /help: the FAQ mentions Google sign-in only when it is switched on at runtime.
export const dynamic = 'force-dynamic'

/** /help for the store apps' in-app browser: only the topics and questions about free features (help-filter.ts). */
export default function AppViewHelpPage() {
  return <HelpContent groups={appViewFaqGroups(helpFaqGroups())} topics={appViewHelpTopics(HELP_TOPICS)} />
}
