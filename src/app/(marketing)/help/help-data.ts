import { faqGroups } from '@/components/marketing/faq/faq-data'
import { getCognitoEnvironment } from '@/lib/env'

/** A Help topic card: a short description and a link to the page that does it. */
export type HelpTopic = { id: string; title: string; body: string; href: string; cta: string }

/** The topic cards at the top of /help (the app view, /app-view/help, shows the free ones; see src/features/app-view/help-filter.ts). */
export const HELP_TOPICS: HelpTopic[] = [
  { id: 'profile', title: 'Your profile', body: 'Edit your Maritime Passport, experience and credentials.', href: '/profile', cta: 'Review profile' },
  { id: 'jobs', title: 'Jobs and applications', body: 'Browse vacancies and follow the status of your applications.', href: '/jobs', cta: 'Browse jobs' },
  { id: 'learning', title: 'Learning', body: 'Continue enrolled courses and find new ones.', href: '/learn', cta: 'Open learning' },
  { id: 'your-data', title: 'Your data & privacy', body: 'Download a copy of your data or permanently delete your account.', href: '/settings#your-data', cta: 'Open data controls' },
  { id: 'newsletter', title: 'Newsletter', body: 'Subscribe, change topics or unsubscribe.', href: '/newsletter', cta: 'Manage newsletter' },
  { id: 'plans', title: 'Plans and prices', body: 'See what Member, Creator Pro and Organization Pro include and cost.', href: '/pricing', cta: 'See pricing' },
  { id: 'refunds', title: 'Refunds and cancellations', body: 'When event tickets, courses and plans can be cancelled or refunded, and how to ask.', href: '/refunds', cta: 'Read the refund policy' },
  { id: 'access-after-paying', title: 'Getting access after paying', body: 'Everything is digital: when your ticket, course or plan appears after payment.', href: '/shipping', cta: 'Read the delivery policy' },
  { id: 'report-content', title: 'Report content', body: 'Use the Report option on any post, job, event or profile. Copyright complaints follow the Copyright & IP policy.', href: '/copyright', cta: 'Copyright & IP policy' },
]

/** Same rule as /auth/sign-in: Google sign-in is only mentioned when it is switched on. */
function isGoogleSignInEnabled() {
  try {
    return getCognitoEnvironment().AWS_COGNITO_GOOGLE_ENABLED
  } catch {
    return false
  }
}

/** The full FAQ for /help. The FAQ mentions Google sign-in only when it is switched on at runtime. */
export function helpFaqGroups() {
  return faqGroups({ googleEnabled: isGoogleSignInEnabled() })
}
