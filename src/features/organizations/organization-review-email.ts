import { note, paragraph, renderEmailFrame } from '@/features/email-design/frame'
import { ORGANIZATION_PRO_TOOLS_NOTE } from './organization-pro-note'
import type { OrganizationReviewNoticeDetails } from './organization-review-notice'

/**
 * Round GP (Global Partners), Part C: the email an organization's applicant gets when its verification is approved,
 * rejected or sent back for changes. Plain and short; a rejection or a request for changes includes the reviewer's
 * reason. Every link is built from the site address setting (NEXT_PUBLIC_SITE_URL), never a fixed domain. Kept free
 * of web-only imports: the outbox worker renders it.
 */
export const ORGANIZATION_REVIEW_EMAIL_FROM = 'Sea N Shore <organizations@mail.seanshore.in>'

export type RenderedOrganizationReviewEmail = { subject: string; text: string; html: string }

/** A subject or name can never carry a line break into a header. */
function oneLine(value: string) {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

/** The site address setting, without a trailing slash; null when it is missing or not an http(s) address. */
export function organizationReviewSiteUrl(value: string | undefined = process.env.NEXT_PUBLIC_SITE_URL) {
  const trimmed = (value ?? '').trim().replace(/\/+$/, '')
  return /^https?:\/\/[^\s/]+/.test(trimmed) ? trimmed : null
}

export function renderOrganizationReviewEmail(input: { details: OrganizationReviewNoticeDetails; siteUrl: string }): RenderedOrganizationReviewEmail {
  const name = oneLine(input.details.companyName) || 'your organization'
  const reason = input.details.reason?.trim() || null
  const pageLink = input.details.companySlug
    ? `${input.siteUrl}/organizations/${encodeURIComponent(input.details.companySlug)}`
    : `${input.siteUrl}/organizations`
  const applicationLink = `${input.siteUrl}/organizations#update-application`

  const copy = input.details.decision === 'approved'
    ? {
      subject: `${name} is verified on Sea N Shore`,
      lead: `Good news: Sea N Shore has verified ${name}. Its page is now public, and its owners and administrators can post updates as the organization.`,
      note: ORGANIZATION_PRO_TOOLS_NOTE,
      link: pageLink,
      linkLabel: 'Open the organization page',
    }
    : input.details.decision === 'rejected'
      ? {
        subject: `${name} was not verified`,
        lead: `Sea N Shore could not verify ${name} from the details you sent.`,
        link: applicationLink,
        linkLabel: 'Review and resubmit',
        note: null,
      }
      : {
        subject: `Changes needed to verify ${name}`,
        lead: `Sea N Shore needs a few changes before it can verify ${name}.`,
        link: applicationLink,
        linkLabel: 'Update your application',
        note: null,
      }

  const text = [
    copy.lead,
    ...(copy.note ? ['', copy.note] : []),
    ...(reason ? ['', 'The reviewer wrote:', reason] : []),
    '',
    `${copy.linkLabel}: ${copy.link}`,
    '',
    'You get this email because you asked Sea N Shore to verify this organization.',
  ].join('\n')

  const design = input.details.decision === 'approved'
    ? { tag: ['Verified', 'green'] as const, title: `${name} is verified`, preheader: 'Your page is now public.', lead: copy.lead }
    : input.details.decision === 'rejected'
      ? {
        tag: ['Not verified', 'red'] as const,
        title: `We could not verify ${name}`,
        preheader: 'You can correct the details and send them again.',
        lead: `${copy.lead} You can correct them and send them again.`,
      }
      : { tag: ['Changes needed', 'amber'] as const, title: 'A few changes are needed', preheader: 'See what the reviewer wrote.', lead: copy.lead }
  const reasonTone = input.details.decision === 'rejected' ? 'red' : 'amber'
  const html = renderEmailFrame({
    siteUrl: input.siteUrl,
    area: 'Organizations',
    preheader: design.preheader,
    tag: [design.tag[0], design.tag[1]],
    title: design.title,
    body: paragraph(design.lead)
      + (copy.note ? note(copy.note, 'ocean', 'What you can do next') : '')
      // Keeps the reviewer's own line breaks, as the old pre-wrap paragraph did.
      + (reason ? note(reason.replace(/\r\n?/g, '\n'), reasonTone, 'The reviewer wrote').replaceAll('\n', '<br>') : ''),
    cta: [copy.linkLabel, copy.link],
    why: 'You get this email because you asked Sea N Shore to verify this organization.',
  })

  return { subject: oneLine(copy.subject), text, html }
}
