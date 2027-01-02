import { learningNotificationCopy, type LearningNotificationCopy } from './learning-notification-copy'
import type { LearningNotificationDetails, LearningNotificationKind } from './learning-notifications'
import { DEFAULT_TIME_ZONE, formatZonedRange, formatZonedTime } from './sessions/session-time'
import { DEFAULT_PUBLIC_SITE_URL } from '@/config/public-site'
import { course, facts, note, paragraph, renderEmailFrame, type FactRow, type Tone } from '@/features/email-design/frame'
import { pluralize } from '@/lib/format'

/**
 * The learning notification email (learning round A, A6; approved design 2 Jan 2027): a tag, a title, the course
 * card, one button and an unsubscribe footer. The unsubscribe link carries the email's own queue id: it is random, names
 * no person, and only ever turns learning emails off for the person it was sent to.
 */

export const LEARNING_EMAIL_FROM = 'Sea N Shore Learning <learning@mail.seanshore.in>'

export function learningEmailSiteUrl(siteUrl?: string) {
  return (siteUrl || process.env.NEXT_PUBLIC_SITE_URL || DEFAULT_PUBLIC_SITE_URL).trim().replace(/\/+$/, '')
}

export function learningUnsubscribeLinks(siteUrl: string, emailId: string) {
  const token = encodeURIComponent(emailId)
  return {
    page: `${siteUrl}/email/learning/unsubscribe?token=${token}`,
    oneClick: `${siteUrl}/api/email/learning/unsubscribe?token=${token}`,
    settings: `${siteUrl}/settings/notifications`,
  }
}

type LearningEmailLayout = { preheader: string; tag: [string, Tone]; title: string; body: string; gold?: boolean }

function quotedTitle(title: string | null | undefined) {
  return title ? `“${title}”` : 'A material'
}

function gradedLayout(details: LearningNotificationDetails, what: 'assignment' | 'quiz'): LearningEmailLayout {
  const score = typeof details.percentage === 'number' ? `${details.percentage}%` : null
  const retry = what === 'assignment' ? 'You can submit again if attempts remain.' : 'You can try again if attempts remain.'
  const tag: [string, Tone] = details.passed === true ? ['Passed', 'green'] : details.passed === false ? ['Not passed yet', 'amber'] : ['Graded', 'ocean']
  const outcome = details.passed === true ? 'PASSED' : details.passed === false ? 'NOT PASSED YET' : 'GRADED'
  return {
    preheader: [score ?? 'Graded', details.passed === true ? 'passed' : details.passed === false ? 'not passed yet' : null].filter(Boolean).join(', '),
    tag,
    title: what === 'assignment' ? 'Your assignment was graded' : 'Your quiz was graded',
    body: course(details.courseTitle, details.lessonTitle ?? undefined, score ? [score, outcome] : undefined)
      + (details.passed === false ? paragraph(`Not passed yet. ${retry}`) : ''),
  }
}

/** The approved design for each learning email (design pack, 2 Jan 2027): a tag, a short title and the course card. */
function learningEmailLayout(kind: LearningNotificationKind, details: LearningNotificationDetails, copy: LearningNotificationCopy): LearningEmailLayout {
  const name = details.courseTitle
  switch (kind) {
    case 'enrolled':
      return { preheader: 'Start whenever you’re ready.', tag: ['Enrolled', 'green'], title: 'You’re enrolled', body: course(name, 'Start whenever you’re ready.') }
    case 'lessons_released': {
      const count = details.count ?? 1
      const title = count > 1 ? `${count} new materials are now available` : `${quotedTitle(details.lessonTitle)} is now available`
      return { preheader: `${title}.`, tag: ['New material', 'ocean'], title, body: course(name) }
    }
    case 'assignment_graded':
      return gradedLayout(details, 'assignment')
    case 'quiz_graded':
      return gradedLayout(details, 'quiz')
    case 'certificate_issued':
      return {
        preheader: 'Well done. Your certificate is ready.',
        tag: ['Certificate', 'gold'],
        gold: true,
        title: 'Congratulations, you earned your certificate',
        body: course(name, 'Your certificate is ready to view and share.'),
      }
    case 'certificate_expiring': {
      const days = details.daysLeft ?? 30
      const when = details.expiresAt
        ? `on ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(details.expiresAt))}`
        : `in ${pluralize(days, 'day')}`
      return {
        preheader: `It expires ${when}.`,
        tag: [`${pluralize(days, 'day')} left`, 'amber'],
        title: `Your certificate expires ${when}`,
        body: course(name) + paragraph('Renew it by taking the course again.'),
      }
    }
    case 'announcement': {
      const title = details.announcementTitle?.trim() || 'New announcement'
      return { preheader: title, tag: ['Announcement', 'ocean'], title, body: course(name) + (copy.detail ? note(copy.detail) : '') }
    }
    case 'session_reminder': {
      const zone = details.timeZone || DEFAULT_TIME_ZONE
      const range = details.startsAt ? formatZonedRange(details.startsAt, details.durationMinutes ?? 60, zone, { withYear: true }) : null
      const split = range ? range.indexOf(', ') : -1
      const rows: FactRow[] = range && split > 0
        ? [['Date', range.slice(0, split)], ['Time', range.slice(split + 2), true]]
        : [['When', range ?? 'Soon', true]]
      if (details.startsAt && zone !== 'UTC') rows.push(['In UTC', formatZonedTime(details.startsAt, 'UTC')])
      return {
        preheader: range ?? copy.subject,
        tag: [details.stage === '1h' ? 'Starting soon' : 'Live session', 'ocean'],
        title: copy.subject,
        body: course(name) + facts(rows) + (copy.detail ? paragraph(copy.detail, { size: 15 }) : ''),
      }
    }
    case 'course_approved':
      return details.revision
        ? { preheader: 'Learners see your changes now.', tag: ['Live', 'green'], title: 'Your changes are approved and live', body: course(name, 'Learners see them now.') }
        : { preheader: 'It’s live in the course catalogue.', tag: ['Live', 'green'], title: 'Your course is approved and live', body: course(name, 'Learners can find it in the course catalogue now.') }
    case 'course_changes_requested':
      return {
        preheader: 'See the reviewer’s note.',
        tag: ['Changes needed', 'amber'],
        title: 'Changes requested for your course',
        body: course(name) + paragraph(details.revision
          ? 'Sea N Shore asked for changes to your edits. The published course is unchanged. Open Studio to see the reviewer’s note.'
          : 'Sea N Shore asked for some changes. Open Studio to see the reviewer’s note.'),
      }
    case 'submissions_to_grade': {
      const count = details.count ?? 1
      const quizAnswers = details.quizAnswerCount ?? 0
      const assignments = details.assignmentCount ?? count - quizAnswers
      const rows: FactRow[] = [
        ...(assignments > 0 ? [['Assignment submissions', String(assignments)] as FactRow] : []),
        ...(quizAnswers > 0 ? [['Quiz attempts with written answers', String(quizAnswers)] as FactRow] : []),
      ]
      const parts = [
        assignments > 0 ? pluralize(assignments, 'assignment') : null,
        quizAnswers > 0 ? pluralize(quizAnswers, 'quiz attempt') : null,
      ].filter(Boolean)
      return {
        preheader: parts.length ? parts.join(' and ') : pluralize(count, 'submission'),
        tag: ['To grade', 'amber'],
        title: `${pluralize(count, 'submission')} ${count === 1 ? 'is' : 'are'} waiting for you`,
        body: course(name) + facts(rows.length ? rows : [['Assignment submissions', String(count)]]),
      }
    }
  }
}

export function learningEmail(input: {
  emailId: string
  kind: LearningNotificationKind
  details: LearningNotificationDetails
  siteUrl?: string
}) {
  const siteUrl = learningEmailSiteUrl(input.siteUrl)
  const copy = learningNotificationCopy(input.kind, input.details)
  const url = `${siteUrl}${copy.path}`
  const links = learningUnsubscribeLinks(siteUrl, input.emailId)
  const footer = 'You get this email because you learn or teach on Sea N Shore.'
  const text = [
    copy.message,
    ...(copy.detail ? [copy.detail] : []),
    `${copy.action}: ${url}`,
    `${footer} Turn off learning emails: ${links.page}`,
    `Or choose your emails in Settings: ${links.settings}`,
  ].join('\n\n')
  const layout = learningEmailLayout(input.kind, input.details, copy)
  const html = renderEmailFrame({
    siteUrl,
    area: 'Learning',
    preheader: layout.preheader,
    tag: layout.tag,
    title: layout.title,
    body: layout.body,
    cta: [copy.action, url],
    why: footer,
    unsubscribe: { label: 'learning emails', url: links.page, settingsUrl: links.settings },
    gold: layout.gold,
  })
  return {
    subject: copy.subject,
    text,
    html,
    headers: [
      { Name: 'List-Unsubscribe', Value: `<${links.oneClick}>` },
      { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
    ],
  }
}
