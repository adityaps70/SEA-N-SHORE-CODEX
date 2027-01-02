import { facts, paragraph, renderEmailFrame } from '@/features/email-design/frame'
import type { NewsletterConfig } from './config'
import { createNewsletterToken } from './tokens'
import { newsletterTopicLabel, type NewsletterTopic } from './topics'

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** Admin-written text: escaped exactly as before, one frame paragraph per blank-line-separated block. */
function paragraphsHtml(text: string) {
  return text
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => paragraph(escapeHtml(block).replaceAll('\n', '<br>'), { raw: true }))
    .join('')
}

/** The inbox preview line: the first real paragraph of the admin's text (skips a short greeting like "Hello,"). */
function campaignPreheader(bodyText: string) {
  const blocks = bodyText.split(/\n{2,}/).map((block) => block.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const first = blocks.find((block) => block.length >= 20) ?? blocks[0] ?? ''
  return first.length > 140 ? `${first.slice(0, 139).trimEnd()}…` : first
}

export function unsubscribeLinks(config: NewsletterConfig, subscriberId: string, now?: Date) {
  if (!config.tokenSecret) throw new Error('newsletter_secret_missing')
  const token = createNewsletterToken({ subscriberId, purpose: 'unsubscribe', secret: config.tokenSecret, now })
  return {
    page: `${config.siteUrl}/newsletter/unsubscribe?token=${encodeURIComponent(token)}`,
    oneClick: `${config.siteUrl}/api/newsletter/unsubscribe?token=${encodeURIComponent(token)}`,
  }
}

export function confirmationEmail(config: NewsletterConfig, input: { subscriberId: string; topics: NewsletterTopic[]; now?: Date }) {
  if (!config.tokenSecret) throw new Error('newsletter_secret_missing')
  const token = createNewsletterToken({ subscriberId: input.subscriberId, purpose: 'confirm', secret: config.tokenSecret, now: input.now })
  const confirmUrl = `${config.siteUrl}/newsletter/confirm?token=${encodeURIComponent(token)}`
  const topics = input.topics.map(newsletterTopicLabel).join(', ')
  const subject = 'Confirm your Sea N Shore newsletter subscription'
  const text = [
    'Please confirm that you want to receive the Sea N Shore newsletter.',
    `Topics: ${topics}`,
    `Confirm here: ${confirmUrl}`,
    'This link expires in 7 days. If you did not ask for this, ignore this email and you will not be subscribed.',
  ].join('\n\n')
  const html = renderEmailFrame({
    siteUrl: config.siteUrl,
    area: 'Newsletter',
    preheader: 'One click and you’re on the list.',
    title: 'Confirm your subscription',
    body: paragraph('Please confirm that you want to receive the Sea N Shore newsletter.')
      + facts([['Topics', topics], ['Link expires in', '7 days']])
      + paragraph('If you did not ask for this, ignore this email and you will not be subscribed.', { size: 14, color: '#5a7180' }),
    cta: ['Confirm subscription', confirmUrl],
    why: 'You received this one-time email because this address was entered on the Sea N Shore newsletter form.',
  })
  return { subject, text, html }
}

export function campaignEmail(
  config: NewsletterConfig,
  input: { subscriberId: string; topic: NewsletterTopic; subject: string; bodyText: string; now?: Date },
) {
  const links = unsubscribeLinks(config, input.subscriberId, input.now)
  const reason = `You are receiving this because you subscribed to "${newsletterTopicLabel(input.topic)}" on Sea N Shore.`
  const postal = process.env.NEWSLETTER_POSTAL_ADDRESS?.trim()
  const text = [
    input.bodyText.trim(),
    '—',
    reason,
    `Unsubscribe: ${links.page}`,
    `Manage topics: ${config.siteUrl}/newsletter`,
    ...(postal ? [postal] : []),
  ].join('\n\n')
  const html = renderEmailFrame({
    siteUrl: config.siteUrl,
    area: 'Newsletter',
    preheader: campaignPreheader(input.bodyText),
    title: input.subject,
    body: paragraphsHtml(input.bodyText)
      + (postal ? paragraph(postal, { size: 12, color: '#5a7180', mb: 0 }) : ''),
    why: `You are receiving this because you subscribed to “${newsletterTopicLabel(input.topic)}” on Sea N Shore.`,
    newsletter: { unsubscribeUrl: links.page, manageUrl: `${config.siteUrl}/newsletter` },
  })

  // In "app" mode Sea N Shore provides the RFC 8058 one-click headers itself;
  // in "ses" mode SES subscription management adds them.
  const headers = config.listUnsubscribeMode === 'app'
    ? [
        { Name: 'List-Unsubscribe', Value: `<${links.oneClick}>` },
        { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
      ]
    : []

  return { subject: input.subject, text, html, headers }
}
