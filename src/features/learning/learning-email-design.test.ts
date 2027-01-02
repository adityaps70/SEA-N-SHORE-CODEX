import { describe, expect, it } from 'vitest'
import { companyInvitationEmail } from './company-training/company-invitation-email'
import { consentWording } from './company-training/crew-rules'
import { courseInvitationEmail } from './course-invitation-email'
import { learningEmail } from './learning-email'
import { LEARNING_NOTIFICATION_KINDS, type LearningNotificationDetails, type LearningNotificationKind } from './learning-notifications'

const site = 'https://example.test'
const emailId = '22222222-2222-4222-8222-222222222222'
const base: LearningNotificationDetails = { courseTitle: 'Example <b>x</b> Course', courseSlug: 'example-course' }
const LOGO = `${site}/brand/email/email-logo-white-on-navy.png`

const samples: Record<LearningNotificationKind, LearningNotificationDetails> = {
  enrolled: base,
  lessons_released: { ...base, count: 1, lessonId: 'l1', lessonTitle: 'Testing the atmosphere' },
  assignment_graded: { ...base, lessonId: 'l2', lessonTitle: 'Entry permit exercise', percentage: 86, passed: true },
  quiz_graded: { ...base, lessonId: 'l3', lessonTitle: 'Final quiz', percentage: 40, passed: false },
  certificate_issued: { ...base, verificationCode: 'CERT1' },
  certificate_expiring: { ...base, verificationCode: 'CERT1', expiresAt: '2027-02-01T00:00:00Z', daysLeft: 30 },
  announcement: { ...base, announcementId: 'a1', announcementTitle: 'New checklist added', announcementExcerpt: 'Please read it before the next session.' },
  session_reminder: { ...base, sessionId: 's1', sessionTitle: 'Live Q&A', startsAt: '2027-01-20T12:30:00Z', durationMinutes: 60, timeZone: 'Asia/Kolkata', stage: '24h' },
  course_approved: { ...base, studioCourseId: 'c1' },
  course_changes_requested: { ...base, studioCourseId: 'c1' },
  submissions_to_grade: { ...base, count: 4, assignmentCount: 3, quizAnswerCount: 1 },
}

describe('learning emails in the approved design', () => {
  it.each(LEARNING_NOTIFICATION_KINDS)('%s renders inside the shared frame with its button, unsubscribe links and escaped course title', (kind) => {
    const email = learningEmail({ emailId, kind, details: samples[kind], siteUrl: site })
    expect(email.html).toContain(LOGO)
    expect(email.html).toContain('>Learning</td>')
    expect(email.html).toContain('COURSE</div>')
    expect(email.html).toContain('Example &lt;b&gt;x&lt;/b&gt; Course')
    expect(email.html).not.toContain('<b>x</b>')
    expect(email.html).toContain(`href="${site}/email/learning/unsubscribe?token=${emailId}"`)
    expect(email.html).toContain('>Turn off learning emails</a>')
    expect(email.html).toContain(`href="${site}/settings/notifications"`)
    expect(email.headers[0]).toEqual({ Name: 'List-Unsubscribe', Value: `<${site}/api/email/learning/unsubscribe?token=${emailId}>` })
  })

  it('keeps links, scores, dates and counts from today’s emails', () => {
    const html = (kind: LearningNotificationKind) => learningEmail({ emailId, kind, details: samples[kind], siteUrl: site }).html
    expect(html('enrolled')).toContain(`href="${site}/learn/courses/example-course/learn"`)
    expect(html('lessons_released')).toContain('“Testing the atmosphere” is now available')
    expect(html('assignment_graded')).toMatch(/86%[\s\S]*PASSED/)
    expect(html('quiz_graded')).toContain('Not passed yet. You can try again if attempts remain.')
    expect(html('certificate_issued')).toContain(`href="${site}/certificates/CERT1"`)
    expect(html('certificate_issued')).toContain('background:#c99a3b')
    expect(html('certificate_expiring')).toContain('Your certificate expires on 1 February 2027')
    expect(html('certificate_expiring')).toContain('30 days left')
    expect(html('announcement')).toContain('Please read it before the next session.')
    expect(html('session_reminder')).toContain('Wed 20 Jan 2027')
    expect(html('session_reminder')).toContain('18:00–19:00')
    expect(html('session_reminder')).toContain('12:30 UTC')
    expect(html('course_approved')).toContain(`href="${site}/learn/studio/courses/c1/edit"`)
    expect(html('course_changes_requested')).toContain('Changes requested for your course')
    expect(html('submissions_to_grade')).toContain('4 submissions are waiting for you')
    expect(html('submissions_to_grade')).toContain('Quiz attempts with written answers')
  })

  it('course invitation keeps its links, subject and text, with no unsubscribe footer', () => {
    const email = courseInvitationEmail({ courseTitle: 'Example <b>x</b> Course', courseSlug: 'example-course', inviterName: 'Test Trainer', siteUrl: site })
    expect(email.subject).toBe("You're invited to Example <b>x</b> Course on Sea N Shore")
    expect(email.html).toContain(LOGO)
    expect(email.html).toContain('Test Trainer added you to a course')
    expect(email.html).toContain(`href="${site}/auth/sign-up"`)
    expect(email.html).toContain(`href="${site}/learn/courses/example-course"`)
    expect(email.html).not.toContain('<b>x</b>')
    expect(email.html).not.toContain('Turn off')
    expect(email.text).toContain(`Create your account: ${site}/auth/sign-up`)
  })

  it('company training invitation shows what the company can see, for members and non-members', () => {
    const guest = companyInvitationEmail({ id: 'inv-1', companyName: 'Example <b>x</b> Ltd', inviterName: 'Test Manager', isMember: false, siteUrl: site })
    expect(guest.html).toContain(LOGO)
    expect(guest.html).toContain('What they can see')
    expect(guest.html).toContain(`href="${site}/auth/sign-up"`)
    expect(guest.html).toContain(`href="${site}/learn/company-invitations/inv-1"`)
    expect(guest.html).not.toContain('<b>x</b>')
    const member = companyInvitationEmail({ id: 'inv-1', companyName: 'Example Ltd', inviterName: 'Test Manager', isMember: true, siteUrl: site })
    expect(member.html).toContain('>Open the invitation</a>')
    expect(member.html).not.toContain('Open the invitation after signing up')
  })

  it('company training invitation takes its sharing text from the consent terms, today’s wording by default', () => {
    const today = consentWording('Example Ltd').summary
    const byDefault = companyInvitationEmail({ id: 'inv-1', companyName: 'Example Ltd', inviterName: 'Test Manager', isMember: true, siteUrl: site })
    expect(byDefault.html).toContain(today)
    expect(byDefault.text).toContain(today)
    const other = companyInvitationEmail({ id: 'inv-1', companyName: 'Example Ltd', inviterName: 'Test Manager', isMember: true, siteUrl: site, consentSummary: 'Other terms sentence.' })
    expect(other.html).toContain('Other terms sentence.')
    expect(other.text).toContain('Other terms sentence.')
    expect(other.html).not.toContain(today)
  })

  it('wraps long names and course titles on narrow screens', () => {
    const long = 'Advanced Enclosed Space Entry and Rescue Procedures for Chemical Tankers and Gas Carriers'
    expect(learningEmail({ emailId, kind: 'enrolled', details: { ...base, courseTitle: long }, siteUrl: site }).html).toMatch(/word-break:break-word">Advanced Enclosed/)
    const invite = courseInvitationEmail({ courseTitle: long, courseSlug: 'x', inviterName: 'Captain Venkataraghavan Subramaniam Ramachandran', siteUrl: site })
    expect(invite.html).toMatch(/word-break:break-word">Captain Venkataraghavan/)
  })
})
