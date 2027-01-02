import { describe, expect, it } from 'vitest'
import { authenticatorNotice } from '@/features/account-security/authenticator-notices'
import { emailChangedNotice } from '@/features/account-security/security-emails'
import { getNewsletterConfig } from '@/features/newsletter/config'
import { campaignEmail, confirmationEmail } from '@/features/newsletter/emails'
import { renderOrganizationReviewEmail } from '@/features/organizations/organization-review-email'
import { renderSupportEmail } from '@/features/support/support-email'

/**
 * Approved email design (2 Jan 2027): the security, organization review, newsletter and support answer emails use
 * the shared frame, keep their real links, escape every value and wrap long names. Placeholder data only.
 */
const site = 'https://staging.placeholder.example'
const LOGO = 'email-logo-white-on-navy.png'
const LONG = 'Placeholder Organisation With A Very Long Registered Name For Wrapping Checks Private Limited'
const TICKET = '1a2b3c4d-1111-4111-8111-111111111111'
const newsletter = getNewsletterConfig({ NEWSLETTER_TOKEN_SECRET: 'placeholder-secret-placeholder-secret-0001', NEXT_PUBLIC_SITE_URL: site })

describe('account, organization, newsletter and support emails in the shared frame', () => {
  it('security emails: frame, red alert, real links', () => {
    const changed = emailChangedNotice({ maskedNewEmail: 'n***@placeholder.example', siteUrl: site })
    expect(changed.html).toContain(LOGO)
    expect(changed.html).toContain('Security alert')
    expect(changed.html).toContain('n***@placeholder.example')
    expect(changed.html).toContain(`href="${site}/contact"`)
    expect(changed.html).toContain('If this wasn’t you')
    expect(emailChangedNotice({ maskedNewEmail: '<b>x</b>', siteUrl: site }).html).not.toContain('<b>x</b>')

    const replaced = authenticatorNotice('replaced', `${site}/`)
    expect(replaced.html).toContain(LOGO)
    expect(replaced.html).toContain(`href="${site}/settings/security"`)
    expect(replaced.html).toContain('>Check two-step verification</a>')
    expect(replaced.html).toContain(`href="${site}/contact"`)
    const reset = authenticatorNotice('reset_by_admin', site)
    expect(reset.html).toContain('Your two-step verification was reset')
    expect(reset.html).toContain('Set up an authenticator app again.')
    expect(reset.html).toContain('>Set up two-step verification</a>')
  })

  it('organization review: frame, tag per decision, reason escaped with its line breaks, long names wrap', () => {
    const details = (decision: 'approved' | 'rejected' | 'changes_requested', reason: string | null = null) => ({ decision, companyName: LONG, companySlug: 'placeholder-org', reason })
    const approved = renderOrganizationReviewEmail({ details: details('approved'), siteUrl: site })
    expect(approved.html).toContain(LOGO)
    expect(approved.html).toContain('>Verified<')
    expect(approved.html).toContain(`href="${site}/organizations/placeholder-org"`)
    expect(approved.html).toContain('word-break:break-word">' + LONG + ' is verified</h1>')
    const rejected = renderOrganizationReviewEmail({ details: details('rejected', 'Line <b>x</b>\nsecond line'), siteUrl: site })
    expect(rejected.html).toContain('>Not verified<')
    expect(rejected.html).toContain(`href="${site}/organizations#update-application"`)
    expect(rejected.html).toContain('Line &lt;b&gt;x&lt;/b&gt;<br>second line')
    expect(rejected.html).not.toContain('<b>x</b>')
    const changes = renderOrganizationReviewEmail({ details: details('changes_requested', 'Placeholder reason.'), siteUrl: site })
    expect(changes.html).toContain('A few changes are needed')
    expect(changes.html).toContain('>Update your application</a>')
  })

  it('newsletter: confirmation and campaign keep their links and headers; the admin text is escaped as before', () => {
    const confirm = confirmationEmail(newsletter, { subscriberId: 'sub-1', topics: ['product_updates'] })
    expect(confirm.html).toContain(LOGO)
    expect(confirm.html).toMatch(new RegExp(`href="${site}/newsletter/confirm\\?token=[^"]+" style="[^"]*">Confirm subscription</a>`))
    expect(confirm.html).not.toContain('Turn off')

    const campaign = campaignEmail(newsletter, { subscriberId: 'sub-1', topic: 'product_updates', subject: 'Placeholder <b>x</b> subject', bodyText: 'Hello,\n\nFirst line <b>x</b>\nsecond line' })
    expect(campaign.html).toContain(LOGO)
    expect(campaign.html).not.toContain('<b>x</b>')
    expect(campaign.html).toContain('First line &lt;b&gt;x&lt;/b&gt;<br>second line')
    expect(campaign.html).toMatch(new RegExp(`href="${site}/newsletter/unsubscribe\\?token=[^"]+" style="color:#4f6472;text-decoration:underline">Unsubscribe</a>`))
    expect(campaign.html).toContain(`href="${site}/newsletter" style="color:#4f6472;text-decoration:underline">Manage topics</a>`)
    expect(campaign.html).toContain('<div style="display:none;max-height:0;overflow:hidden;opacity:0">First line &lt;b&gt;x&lt;/b&gt; second line</div>')
  })

  it('support answer: frame, staff text in the note (escaped, line breaks kept), link only for members', () => {
    const base = { ticketId: TICKET, topic: 'account', senderName: LONG, senderEmail: 'sender@placeholder.example', siteUrl: site, body: 'Thanks <b>x</b>\nsecond line\n\nNext paragraph' }
    const member = renderSupportEmail({ ...base, kind: 'sender_admin_reply', signedIn: true })
    expect(member.html).toContain(LOGO)
    expect(member.html).toContain('Request SNS-1A2B3C4D')
    expect(member.html).toContain('Sea N Shore support wrote')
    expect(member.html).toContain('Thanks &lt;b&gt;x&lt;/b&gt;<br>second line<br><br>Next paragraph')
    expect(member.html).toContain(`href="${site}/help/requests/${TICKET}"`)
    const visitor = renderSupportEmail({ ...base, kind: 'sender_admin_reply', signedIn: false })
    expect(visitor.html).not.toContain('/help/requests/')
    expect(visitor.html).toContain('To answer, reply to this email.')
    // The internal operations emails keep their plain frame.
    expect(renderSupportEmail({ ...base, kind: 'operations_new_ticket', signedIn: false }).html).not.toContain(LOGO)
  })
})
