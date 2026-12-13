import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { faqGroups, faqJsonLd, jsonLdScript, landingFaqs } from './faq-data'

// Auto-pay free trials (PR 4): the trial answers follow the date (1 Jan 2027 00:00 IST); these tests describe the offer
// before it unless they pass another `now`.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-13T06:30:00.000Z'))
})
afterEach(() => vi.useRealTimers())

describe('FAQ data', () => {
  it('has the eight help groups with unique question ids', () => {
    const groups = faqGroups()
    expect(groups.map((group) => group.title)).toEqual([
      'Joining Sea N Shore',
      'Seafarers & shore professionals',
      'Companies & organizations',
      'Global partners',
      'Courses & events',
      'Messages, connections & communities',
      'Payments & plans',
      'Account & privacy',
    ])
    const ids = groups.flatMap((group) => group.items.map((item) => item.id))
    expect(new Set(ids).size).toBe(ids.length)
    for (const item of groups.flatMap((group) => group.items)) {
      expect(item.question.endsWith('?')).toBe(true)
      expect(item.answer.length).toBeGreaterThan(40)
    }
  })

  it('picks 8–10 questions for the landing page', () => {
    const items = landingFaqs()
    expect(items.length).toBeGreaterThanOrEqual(8)
    expect(items.length).toBeLessThanOrEqual(10)
    expect(items[0].question).toBe('Is Sea N Shore free?')
  })

  it('states the plan prices, free trials, auto-renewal and verification rules from the price list', () => {
    const text = faqGroups().flatMap((group) => group.items.map((item) => item.answer)).join('\n')
    expect(text).toContain('₹99 a month or ₹999 a year')
    expect(text).toContain('₹1,999 a month, ₹10,000 for 6 months or ₹14,999 a year')
    expect(text).toContain('first 3 months are free')
    expect(text).toContain('first 2 months are free')
    expect(text).not.toContain('₹100 a month')
    expect(text).not.toContain('lifetime')
    expect(text).toContain('Cashfree')
    expect(text).toContain('cancel auto-renew at any time')
    expect(text).toContain('reviews and approves every organization before its page is published')
    expect(text).toContain('info@beaufortmarine.in')
    expect(text).toContain('DG format')
  })

  it('answers the joining, company, hiring and global-partner questions for this site’s real flows', () => {
    const items = faqGroups().flatMap((group) => group.items)
    const byId = (id: string) => items.find((item) => item.id === id)
    expect(byId('who-can-join')?.answer).toContain('Seafarer, Shore Professional, Recruiter / HR, Trainer / Instructor, Student / Cadet, Seafarer Family, Maritime Enthusiast or Other')
    expect(byId('register-seafarer')?.answer).toContain('check your spam or junk folder')
    expect(byId('register-seafarer')?.answer).toContain('Maritime Passport')
    expect(byId('why-join')?.answer).toContain('no middlemen')
    expect(byId('register-company')?.answer).toContain('Register a new organization')
    expect(byId('register-company')?.answer).toContain('Sea N Shore team reviews and approves')
    expect(byId('why-register-company')?.answer).toMatch(/^Registering is free/)
    expect(byId('why-register-company')?.answer).toContain('Organization Pro adds')
    expect(byId('post-job')?.answer).toContain('Hiring and choose Post a job')
    expect(byId('post-job')?.answer).toContain('one vacancy per job')
    expect(byId('find-seafarers')?.answer).toContain('My Network')
    expect(byId('find-seafarers')?.answer).toContain('Hiring → Applicants')
    expect(byId('global-partner')?.answer).toContain('like-minded companies to represent the Sea N Shore global community in their countries')
    expect(byId('global-partner')?.answer).toContain('"Global partnership"')
    expect(byId('global-partner')?.link).toEqual({ href: '/contact', label: 'Contact us about a global partnership' })
    expect(byId('global-partner-benefits')?.answer).toContain('Global visibility for your company across the Sea N Shore community, bringing you more business')
    expect(items.some((item) => /mentor/i.test(item.question))).toBe(false)
  })

  it('only mentions Google sign-in when it is enabled, and never mobile-number sign-in', () => {
    const answer = (googleEnabled: boolean) =>
      faqGroups({ googleEnabled }).flatMap((group) => group.items).find((item) => item.id === 'sign-in')?.answer ?? ''
    expect(answer(true)).toContain('Google')
    expect(answer(false)).not.toContain('Google')
    expect(answer(false)).not.toContain('mobile number')
    expect(answer(false)).toContain('spam or junk folder')
  })

  it('builds FAQPage structured data that cannot break out of its script tag', () => {
    const data = faqJsonLd([{ id: 'x', question: 'Q?', answer: 'Use </script> safely' }])
    expect(data).toEqual({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: [{ '@type': 'Question', name: 'Q?', acceptedAnswer: { '@type': 'Answer', text: 'Use </script> safely' } }],
    })
    const json = jsonLdScript(data)
    expect(json).not.toContain('</script>')
    expect(JSON.parse(json)).toEqual(data)
  })

  it('answers messaging, connections, communities, password reset and a lost two-step device from the real rules (round H, H7)', () => {
    const items = faqGroups().flatMap((group) => group.items)
    const byId = (id: string) => items.find((item) => item.id === id)
    expect(byId('messaging')?.answer).toContain('My connections only')
    expect(byId('messaging')?.answer).toContain('Everyone on Sea N Shore')
    expect(byId('messaging')?.answer).toContain('edit a message for 5 minutes')
    expect(byId('messaging')?.answer).toContain('Settings → Blocked & muted')
    expect(byId('connections')?.answer).toContain('up to 50 connection requests in 24 hours')
    expect(byId('connections')?.answer).toContain('after 7 days')
    expect(byId('connections')?.answer).toContain('Only me')
    expect(byId('communities')?.answer).toContain('Request to join')
    expect(byId('communities')?.answer).toContain('Creator Pro (including the free trial) can run one community')
    expect(byId('password-reset')?.answer).toContain('Forgot password?')
    expect(byId('password-reset')?.answer).toContain('up to 5 codes an hour')
    expect(byId('lost-two-step-device')?.answer).toContain('there are no backup codes')
    expect(byId('lost-two-step-device')?.answer).toContain('Contact form')
    expect(byId('lost-two-step-device')?.link).toEqual({ href: '/contact?topic=account#contact-form', label: 'Contact support about a lost device' })
  })
})

describe('FAQ free-trial answers switch at 1 Jan 2027 00:00 IST (auto-pay trials, PR 4)', () => {
  const answer = (id: string, now: Date) => faqGroups({ now }).flatMap((group) => group.items).find((item) => item.id === id)!.answer

  it('keeps today’s answers until midnight IST on 31 Dec 2026', () => {
    const before = new Date('2026-12-31T18:29:59.000Z')
    expect(answer('free-trial', before)).toMatch(/^Start the free trial from Settings → Membership & billing \(or an organization’s Plan & billing\) with no payment details: Creator Pro is free for 3 months and Organization Pro for 2 months/)
    expect(answer('plans', before)).toContain('the first 3 months are free')
    // The no-payment trials keep their terms: reminded 7 days and 1 day before.
    expect(answer('free-trial', before)).toContain('We remind you 7 days and 1 day before.')
  })

  it('explains the one-month auto-pay trial from 1 Jan 2027', () => {
    const after = new Date('2026-12-31T18:30:00.000Z')
    expect(answer('free-trial', after)).toBe('Creator Pro and Organization Pro each come with a one-month free trial, once per member and once per organization. Start it in Settings → Membership & billing (or an organization’s Plan & billing) by setting up auto-pay at checkout with UPI AutoPay, a card or a bank account; setting it up may include a refundable ₹1 check. Before you approve, you see the date the trial ends and the price you will pay after it. If you do not cancel, the first payment is taken automatically on that date, and we email you 7 days and 3 days before. To cancel, turn off auto-renew in the same place at least 2 days before the trial end date: you are not charged, and Pro stays on until that date.')
    // Owner (13 Dec): the auto-pay trial's reminders go 7 days and 3 days before the first payment.
    expect(answer('free-trial', after)).toContain('we email you 7 days and 3 days before.')
    expect(answer('free-trial', after)).not.toContain('1 day before')
    expect(answer('plans', after)).toContain('recruit independently; the first month is free. Organization Pro costs')
    expect(answer('org-pro', after)).toMatch(/; the first month is free\.$/)
    expect(answer('why-register-company', after)).toContain('every organization can start with a one-month free trial, with auto-pay set up at checkout.')
    // The landing page uses the same answers.
    expect(landingFaqs({ now: after }).find((item) => item.id === 'free-trial')?.answer).toBe(answer('free-trial', after))
  })
})
