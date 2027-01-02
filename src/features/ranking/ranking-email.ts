import type { JobAlertEmailPayload } from './job-alerts'
import { DEFAULT_PUBLIC_SITE_URL } from '@/config/public-site'
import { item, paragraph, renderEmailFrame, section, type Tone } from '@/features/email-design/frame'

/**
 * Round G: the job alert email (G3) and the weekly digest email (G6), in the shared email frame (approved design,
 * 2 Jan 2027), with an unsubscribe footer for that topic only. The unsubscribe token is the email's random
 * queue id. Emails name jobs, pages and posts the recipient can already open; never a member's
 * email address, and never anything the recipient could not see on the site.
 */
export const RANKING_EMAIL_TOPICS = ['job_alerts', 'weekly_digest'] as const
export type RankingEmailTopic = (typeof RANKING_EMAIL_TOPICS)[number]

export const RANKING_EMAIL_FROM: Record<RankingEmailTopic, string> = {
  job_alerts: 'Sea N Shore Jobs <jobs@mail.seanshore.in>',
  weekly_digest: 'Sea N Shore <digest@mail.seanshore.in>',
}

export const RANKING_EMAIL_TOPIC_LABELS: Record<RankingEmailTopic, string> = {
  job_alerts: 'job alert emails',
  weekly_digest: 'the weekly digest',
}

export function rankingEmailSiteUrl(siteUrl?: string) {
  return (siteUrl || process.env.NEXT_PUBLIC_SITE_URL || DEFAULT_PUBLIC_SITE_URL).trim().replace(/\/+$/, '')
}

export function rankingUnsubscribeLinks(siteUrl: string, emailId: string) {
  const token = encodeURIComponent(emailId)
  return {
    page: `${siteUrl}/email/unsubscribe?token=${token}`,
    oneClick: `${siteUrl}/api/email/unsubscribe?token=${token}`,
    settings: `${siteUrl}/settings/notifications`,
  }
}

export function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

export type RenderedEmail = { subject: string; text: string; html: string; headers: Array<{ Name: string; Value: string }> }

/** The topic's frame: the shared email design with this topic's unsubscribe footer, plus the text footer and headers. */
export function emailFrame(input: {
  siteUrl: string
  emailId: string
  topic: RankingEmailTopic
  footer: string
  design: { area: string; preheader: string; tag?: [string, Tone]; title: string; body: string; cta: [string, string] }
}) {
  const links = rankingUnsubscribeLinks(input.siteUrl, input.emailId)
  const html = renderEmailFrame({
    siteUrl: input.siteUrl,
    ...input.design,
    why: input.footer,
    unsubscribe: { label: RANKING_EMAIL_TOPIC_LABELS[input.topic], url: links.page, settingsUrl: links.settings },
  })
  const textFooter = `${input.footer} Turn off ${RANKING_EMAIL_TOPIC_LABELS[input.topic]}: ${links.page}\n\nOr choose your emails in Settings: ${links.settings}`
  const headers = [
    { Name: 'List-Unsubscribe', Value: `<${links.oneClick}>` },
    { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
  ]
  return { html, textFooter, headers }
}

export function jobAlertEmail(input: { emailId: string; payload: JobAlertEmailPayload; siteUrl?: string }): RenderedEmail {
  const siteUrl = rankingEmailSiteUrl(input.siteUrl)
  const { payload } = input
  const count = payload.jobs.length
  const prefix = payload.test ? '[Test] ' : ''
  const subject = count
    ? `${prefix}${count} new job${count === 1 ? '' : 's'} for “${payload.alertName}”`
    : `${prefix}No new jobs for “${payload.alertName}” right now`
  const intro = count
    ? `${count} new job${count === 1 ? '' : 's'} match your alert “${payload.alertName}” and your profile.`
    : `No new jobs match your alert “${payload.alertName}” right now. (Test email: real alerts are only sent when something new matches.)`
  const rows = payload.jobs.map((job) => {
    const url = `${siteUrl}/jobs/${encodeURIComponent(job.id)}?src=job_alert`
    const meta = [job.companyName, job.location].filter(Boolean).join(' · ')
    return {
      text: `${job.title}\n${meta}\n${job.label}\n${url}`,
      html: item(job.title, url, meta || undefined, job.label || undefined),
    }
  })
  const alertsUrl = `${siteUrl}/jobs/alerts?src=job_alert`
  const footer = 'You get this email because you set up a job alert on Sea N Shore.'
  const frame = emailFrame({
    siteUrl,
    emailId: input.emailId,
    topic: 'job_alerts',
    footer,
    design: {
      area: 'Jobs',
      preheader: count ? `${payload.jobs[0]!.title}${count > 1 ? ` and ${count - 1} more` : ''}` : intro,
      tag: ['Job alert', 'ocean'],
      title: count ? `${count} new job${count === 1 ? '' : 's'} for you` : 'No new jobs right now',
      body: paragraph(count ? `${count === 1 ? 'It matches' : 'They match'} your alert “${payload.alertName}” and your profile.` : intro)
        + rows.map((row) => row.html).join('')
        + (rows.length ? '<div style="height:10px"></div>' : ''),
      cta: ['Manage job alerts', alertsUrl],
    },
  })
  return {
    subject,
    text: [intro, ...rows.map((row) => row.text), `Manage job alerts: ${alertsUrl}`, frame.textFooter].join('\n\n'),
    html: frame.html,
    headers: frame.headers,
  }
}

type DigestEmailPayload = import('./weekly-digest').DigestPayload

/** "posts, jobs and a course": the preview line lists the sections this week's summary has. */
function listWords(words: string[]) {
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? '')
}

/** Round G (G6): the weekly digest. Text and links only (no images, no tracking pixel); every link carries ?src=digest. */
export function weeklyDigestEmail(input: { emailId: string; payload: DigestEmailPayload; siteUrl?: string }): RenderedEmail {
  const siteUrl = rankingEmailSiteUrl(input.siteUrl)
  const { payload } = input
  const link = (path: string) => `${siteUrl}${path}${path.includes('?') ? '&' : '?'}src=digest`
  // `meta` is the text part's wording; `card` splits a job's company and match label for the HTML card, as designed.
  const sections: Array<{ key: string; title: string; items: Array<{ text: string; meta?: string | null; card?: { meta?: string | null; tag?: string | null }; url: string }> }> = [
    { key: 'posts', title: 'Posts you haven’t seen', items: payload.posts.map((post) => ({ text: post.firstLine, meta: post.authorName, url: link(`/posts/${encodeURIComponent(post.id)}`) })) },
    { key: 'jobs', title: 'Jobs for you', items: payload.jobs.map((job) => ({ text: job.title, meta: `${job.companyName} · ${job.label}`, card: { meta: job.companyName, tag: job.label }, url: link(`/jobs/${encodeURIComponent(job.id)}`) })) },
    { key: 'people', title: 'People you may know', items: payload.people.map((person) => ({ text: person.name, meta: person.reason ?? person.headline, url: link(`/people/${encodeURIComponent(person.slug)}`) })) },
    { key: 'events', title: 'Events', items: payload.events.map((event) => ({ text: event.title, meta: event.when, url: link(`/events/${encodeURIComponent(event.id)}`) })) },
    { key: 'a course', title: 'A course for you', items: payload.courses.map((course) => ({ text: course.title, meta: course.reason, url: link(`/learn/courses/${encodeURIComponent(course.slug)}`) })) },
  ].filter((section) => section.items.length)
  const prefix = payload.test ? '[Test] ' : ''
  const subject = `${prefix}Your week on Sea N Shore`
  const footer = 'You get this weekly summary because you are a Sea N Shore member.'
  const frame = emailFrame({
    siteUrl,
    emailId: input.emailId,
    topic: 'weekly_digest',
    footer,
    design: {
      area: 'Weekly summary',
      preheader: sections.length ? `New ${listWords(sections.map((entry) => entry.key))} for you` : 'Here is what is new for you this week.',
      title: 'Your week on Sea N Shore',
      body: paragraph('Here is what is new for you this week.', { mb: 4 })
        + sections.map((entry) => section(entry.title) + entry.items.map((row) => item(row.text, row.url, (row.card ? row.card.meta : row.meta) || undefined, row.card?.tag || undefined)).join('')).join('')
        + '<div style="height:12px"></div>',
      cta: ['Open Sea N Shore', link('/home')],
    },
  })
  const text = [
    'Here is what is new for you this week.',
    ...sections.map((section) => [section.title.toUpperCase(), ...section.items.map((item) => `${item.text}${item.meta ? ` (${item.meta})` : ''}\n${item.url}`)].join('\n\n')),
    `Open Sea N Shore: ${link('/home')}`,
    frame.textFooter,
  ].join('\n\n')
  return { subject, text, html: frame.html, headers: frame.headers }
}
