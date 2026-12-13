import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }))
vi.mock('./actions', () => ({
  startPlanCheckoutAction: vi.fn(),
  checkPlanCheckoutAction: vi.fn(),
  cancelAutoRenewAction: vi.fn(),
  reopenPlanCheckoutAction: vi.fn(),
  restartPlanCheckoutAction: vi.fn(),
  previewPlanCouponAction: vi.fn(),
  startPlanTrialAction: vi.fn(),
}))

import { PricingSection } from '@/components/marketing/landing/landing-closing'
import { faqGroups, landingFaqs } from '@/components/marketing/faq/faq-data'
import { buildPlanBillingView } from './billing-view'
import { OrganizationProChooser } from './components/organization-pro-chooser'
import { PlanBillingPanel } from './components/plan-billing-panel'
import { PlanCards, summarizePlanPrices } from './components/plan-cards'
import { MANDATE_TRIALS_FROM, PAID_PLAN_CODES, PLAN_PRICES } from './plans'
import { testPrice } from './testing/memory-billing-store'
import {
  faqFreeTrialAnswer,
  faqOrganizationTrialClause,
  faqPlanTrialClause,
  planCardTrialNote,
  publicTrialOfferLabel,
  trialBadge,
} from './trial-copy'

/**
 * Auto-pay free trials (PR 4), the wording contract: from 1 Jan 2027 00:00 IST (MANDATE_TRIALS_FROM) nothing a member
 * or visitor is served may still describe the old offer (no payment details, 3 / 2 months free, no card needed).
 *
 * 1. The old sentences exist in one module only, trial-copy.ts, where each is behind trialsAreAutoPay.
 * 2. Every public surface and the billing page, rendered for a moment on or after the switch, contains none of them.
 */

const OLD_PHRASES = [
  /no payment details/i,
  /\b[23] months free\b/i,
  /\bfree for [23] months\b/i,
  /\bfirst [23] months (are )?free\b/i,
  /\b[23]-month free trial\b/i,
  /\bno card needed\b/i,
]

function oldPhrasesIn(text: string) {
  return OLD_PHRASES.filter((phrase) => phrase.test(text)).map(String)
}

const SRC = path.resolve(__dirname, '../..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : []
  })
}

/** Code, without comments (the doc comments may name the old offer). */
function withoutComments(source: string) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1').replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
}

/** Source patterns of the old offer's wording. */
const OLD_SOURCE_PATTERNS = [
  /no payment details/i,
  /months free/,
  /first (\$\{[^}]*\}|\d+) months are free/,
  /free for \$\{TRIAL_MONTHS/,
]

/** Where those may still appear, and why. */
const ALLOWED_SOURCES: Record<string, string> = {
  'features/billing/trial-copy.ts': 'the only home of the old sentences, each behind trialsAreAutoPay (tested below)',
}

describe('the old trial wording is never served from 1 Jan 2027 00:00 IST', () => {
  afterEach(() => cleanup())

  it('lives only in trial-copy.ts (admin pages excluded: not member-facing)', () => {
    const offenders: string[] = []
    for (const file of sourceFiles(SRC)) {
      const relative = path.relative(SRC, file).split(path.sep).join('/')
      if (relative.startsWith('app/(app)/admin/') || relative.includes('/admin-')) continue
      if (ALLOWED_SOURCES[relative]) continue
      const code = withoutComments(readFileSync(file, 'utf8'))
      for (const pattern of OLD_SOURCE_PATTERNS) {
        if (pattern.test(code)) offenders.push(`${relative}: ${pattern}`)
      }
      // "No card needed" is allowed only about the free membership, never about a trial.
      for (const line of code.split('\n')) {
        if (/no card needed/i.test(line) && !/Free for every seafarer|Membership is free/.test(line)) offenders.push(`${relative}: no card needed`)
      }
    }
    expect(offenders).toEqual([])
  })

  const MOMENTS = [MANDATE_TRIALS_FROM, new Date(MANDATE_TRIALS_FROM.getTime() + 1000), new Date('2027-06-15T06:00:00.000Z')]

  it.each(MOMENTS.map((moment) => [moment.toISOString(), moment] as const))('trial-copy.ts at %s', (_label, now) => {
    const texts = [
      ...PAID_PLAN_CODES.flatMap((plan) => [trialBadge(plan, now), publicTrialOfferLabel(plan, now), faqPlanTrialClause(plan, now)]),
      planCardTrialNote(now),
      faqFreeTrialAnswer(now),
      faqOrganizationTrialClause(now),
    ]
    for (const text of texts) expect(oldPhrasesIn(text), text).toEqual([])
  })

  it('…and still describes the old offer one second before the switch', () => {
    const before = new Date(MANDATE_TRIALS_FROM.getTime() - 1000)
    expect(trialBadge('creator_pro', before)).toBe('3 months free')
    expect(trialBadge('organization_pro', before)).toBe('2 months free')
    expect(planCardTrialNote(before)).toBe('Start with a free trial, no payment details needed.')
    expect(publicTrialOfferLabel('organization_pro', before)).toBe('Try Organization Pro free for 2 months. No payment details needed.')
  })

  it.each(MOMENTS.map((moment) => [moment.toISOString(), moment] as const))('FAQ (Help and landing page) at %s', (_label, now) => {
    for (const item of faqGroups({ now }).flatMap((group) => group.items)) {
      // The membership answer says the free account needs no card: that is not about the trial.
      const text = item.id === 'is-it-free' ? item.answer.replace(/with no card needed/i, '') : item.answer
      expect(oldPhrasesIn(text), item.id).toEqual([])
    }
    for (const item of landingFaqs({ now })) expect(oldPhrasesIn(item.answer.replace(/with no card needed/i, '')), item.id).toEqual([])
  })

  it.each(MOMENTS.map((moment) => [moment.toISOString(), moment] as const))('plan cards (/pricing, /plans) and the landing pricing at %s', (_label, now) => {
    const prices = Object.entries(PLAN_PRICES).flatMap(([plan, byInterval]) => Object.entries(byInterval).map(([interval, amountMinor]) => testPrice({ id: `${plan}-${interval}`, planCode: plan as 'creator_pro', interval: interval as 'month', amountMinor })))
    const { container, unmount } = render(<PlanCards prices={prices} creatorAction={null} organizationAction={null} now={now} />)
    expect(oldPhrasesIn(container.textContent ?? '')).toEqual([])
    expect(container.textContent).toContain('1 month free')
    unmount()
    const noPrices = render(<PlanCards prices={[]} creatorAction={null} organizationAction={null} now={now} />)
    expect(oldPhrasesIn(noPrices.container.textContent ?? '')).toEqual([])
    noPrices.unmount()
    const landing = render(<PricingSection prices={{ creator: summarizePlanPrices(prices, 'creator_pro'), organization: summarizePlanPrices(prices, 'organization_pro') }} now={now} />)
    expect(oldPhrasesIn(landing.container.textContent ?? '')).toEqual([])
  })

  it.each(MOMENTS.map((moment) => [moment.toISOString(), moment] as const))('billing page and Organization Pro chooser at %s', (_label, now) => {
    const prices = [testPrice({ amountMinor: 9900 }), testPrice({ id: 'y', interval: 'year', amountMinor: 99900 })]
    const billing = { access: null, accessIsCurrent: false, checkout: null, pendingCheckout: null, payments: [], trial: null }
    // Without a loaded offer (the page's fallback) and with each offer the server can give after the switch.
    for (const offer of [undefined, { kind: 'mandate' as const, endsAt: new Date(now.getTime() + 31 * 86_400_000) }, { kind: 'none' as const, reason: 'outside_india' as const }]) {
      const view = buildPlanBillingView({ plan: 'creator_pro', billing, prices, configured: true, now, ...(offer ? { offer } : {}) })
      expect(oldPhrasesIn(view.trialOffer ?? '')).toEqual([])
      const { container, unmount } = render(<PlanBillingPanel view={view} target={{ kind: 'personal' }} eyebrow="Personal plan" description="Creator Pro." />)
      expect(oldPhrasesIn(container.textContent ?? '')).toEqual([])
      unmount()
    }
    const chooser = render(<OrganizationProChooser path={{ kind: 'none' } as never} candidates={[]} trialLine={publicTrialOfferLabel('organization_pro', now)} />)
    expect(oldPhrasesIn(chooser.container.textContent ?? '')).toEqual([])
  })
})
