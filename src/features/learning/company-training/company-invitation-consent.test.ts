import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db/client', () => ({ query: vi.fn(), withTransaction: vi.fn() }))

import { companyInvitationEmail } from './company-invitation-email'

/**
 * The crew training invitation email quotes the same sharing terms the invitation page will show (owner, 2 Jan 2027):
 * v1 while the organization's private training is off or past its end date, v2 only while it is open. Placeholder data.
 */
const base = { id: '11111111-1111-4111-8111-111111111111', companyName: 'Placeholder Shipping', inviterName: 'A. Trainer', isMember: true, siteUrl: 'https://seanshore.example' }
const V1_SUMMARY = 'Placeholder Shipping will see your progress and certificates for the courses it assigns you, and nothing else. You can stop sharing at any time from My Learning.'

describe('crew training invitation email: consent wording', () => {
  it('private training off: the v1 summary, word for word, in the text and HTML parts', () => {
    const email = companyInvitationEmail({ ...base, consentVersion: 'company-training-v1' })
    expect(email.text).toContain(V1_SUMMARY)
    expect(email.html).toContain(V1_SUMMARY)
    expect(`${email.text} ${email.html}`).not.toMatch(/quiz score/)
  })

  it('private training open: the v2 summary', () => {
    const email = companyInvitationEmail({ ...base, consentVersion: 'company-training-v2' })
    expect(email.text).toContain('Placeholder Shipping will see your progress, quiz scores and certificates for its courses, and nothing else.')
    expect(email.text).not.toContain(V1_SUMMARY)
  })

  it('without a version (older callers): the v1 terms, as before private training', () => {
    expect(companyInvitationEmail(base).text).toContain(V1_SUMMARY)
  })
})
