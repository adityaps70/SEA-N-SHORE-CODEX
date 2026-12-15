import { describe, expect, it } from 'vitest'
import { faqGroups } from '@/components/marketing/faq/faq-data'
import { HELP_TOPICS } from '@/app/(marketing)/help/help-data'
import {
  APP_VIEW_EXCLUDED_FAQ_IDS,
  APP_VIEW_EXCLUDED_HELP_TOPIC_IDS,
  APP_VIEW_FAQ_IDS,
  APP_VIEW_HELP_TOPIC_IDS,
  appViewFaqGroups,
  appViewHelpTopics,
} from './help-filter'

const VARIANTS = [
  { googleEnabled: false, now: new Date('2026-12-15T12:00:00+05:30') },
  { googleEnabled: true, now: new Date('2027-01-02T12:00:00+05:30') },
]

describe('Help in the app view: free features only', () => {
  it('has a decision for every FAQ question: each id is either shown or left out, never both', () => {
    const shown = new Set<string>(APP_VIEW_FAQ_IDS)
    const excluded = new Set(Object.keys(APP_VIEW_EXCLUDED_FAQ_IDS))
    expect([...shown].filter((id) => excluded.has(id))).toEqual([])
    for (const options of VARIANTS) {
      const ids = faqGroups(options).flatMap((group) => group.items.map((item) => item.id))
      expect(ids.filter((id) => !shown.has(id) && !excluded.has(id))).toEqual([])
      expect([...shown, ...excluded].filter((id) => !ids.includes(id))).toEqual([])
    }
  })

  it('has a decision for every Help topic card', () => {
    const shown = new Set<string>(APP_VIEW_HELP_TOPIC_IDS)
    const excluded = new Set(Object.keys(APP_VIEW_EXCLUDED_HELP_TOPIC_IDS))
    expect([...shown].filter((id) => excluded.has(id))).toEqual([])
    expect(HELP_TOPICS.map((topic) => topic.id).sort()).toEqual([...shown, ...excluded].sort())
  })

  it('leaves out paid plans, prices, buying, selling, posting jobs and organisation admin', () => {
    for (const id of ['plans', 'free-trial', 'renewal', 'plan-ends', 'refunds', 'paid-checkout', 'sell', 'post-job', 'org-pro', 'why-register-company', 'team', 'register-company']) {
      expect(APP_VIEW_EXCLUDED_FAQ_IDS).toHaveProperty(id)
    }
    for (const options of VARIANTS) {
      const groups = appViewFaqGroups(faqGroups(options))
      const items = groups.flatMap((group) => group.items)
      for (const item of items) {
        expect(`${item.question} ${item.answer}`).not.toMatch(/₹|\bprices?\b|Organization Pro|free trial|auto-pay|checkout|renews?\b/i)
        if (item.link) expect(item.link.href).not.toMatch(/pricing|checkout|plans|billing/)
      }
      // Groups with nothing left are dropped (their "Jump to" chip goes too).
      expect(groups.map((group) => group.id)).toEqual(['joining', 'seafarers', 'organizations', 'learning-events', 'network', 'account'])
    }
    const topics = appViewHelpTopics(HELP_TOPICS)
    expect(topics.map((topic) => topic.href)).toEqual(['/profile', '/jobs', '/settings#your-data', '/newsletter', '/copyright'])
  })

  it('keeps the free questions in their usual order', () => {
    const ids = appViewFaqGroups(faqGroups()).flatMap((group) => group.items.map((item) => item.id))
    expect(ids).toEqual([...APP_VIEW_FAQ_IDS])
    for (const id of ['is-it-free', 'sign-in', 'maritime-passport', 'apply', 'messaging', 'delete-account', 'password-reset', 'contact']) expect(ids).toContain(id)
  })
})
