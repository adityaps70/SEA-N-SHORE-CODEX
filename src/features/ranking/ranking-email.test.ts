import { describe, expect, it } from 'vitest'
import { jobAlertEmail, weeklyDigestEmail } from './ranking-email'

/** Approved email design (2 Jan 2027): job alert and weekly summary in the shared frame, same links, text and headers. */
const siteUrl = 'https://seanshore.example'
const emailId = 'email-1'
const job = (id: string, title: string) => ({ id, title, companyName: 'Example Shipping', location: 'Port City', label: 'Matches your rank' })

describe('job alert email', () => {
  it('renders in the shared frame with each job, the alert link and its own unsubscribe', () => {
    const email = jobAlertEmail({ emailId, siteUrl, payload: { alertId: 'a1', alertName: 'Chief Officer', jobs: [job('j1', 'Chief Officer'), job('j2', 'Second Officer')] } })
    expect(email.subject).toBe('2 new jobs for “Chief Officer”')
    expect(email.html).toContain('email-logo-white-on-navy.png')
    expect(email.html).toContain('>2 new jobs for you</h1>')
    expect(email.html).toContain('They match your alert “Chief Officer” and your profile.')
    expect(email.html).toContain(`href="${siteUrl}/jobs/j1?src=job_alert"`)
    expect(email.html).toContain('Example Shipping · Port City')
    expect(email.html).toContain('Matches your rank')
    expect(email.html).toContain(`href="${siteUrl}/jobs/alerts?src=job_alert"`)
    expect(email.html).toContain(`href="${siteUrl}/email/unsubscribe?token=email-1"`)
    expect(email.html).toContain('Turn off job alert emails')
    expect(email.html).toContain(`href="${siteUrl}/settings/notifications"`)
    expect(email.html).toContain('Chief Officer and 1 more')
    expect(email.text).toContain('2 new jobs match your alert “Chief Officer” and your profile.')
    expect(email.text).toContain(`Manage job alerts: ${siteUrl}/jobs/alerts?src=job_alert`)
    expect(email.headers).toEqual([
      { Name: 'List-Unsubscribe', Value: `<${siteUrl}/api/email/unsubscribe?token=email-1>` },
      { Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' },
    ])
  })

  it('escapes job titles and alert names, and wraps long titles', () => {
    const long = 'Chief Officer '.repeat(12).trim()
    const email = jobAlertEmail({ emailId, siteUrl, payload: { alertId: 'a1', alertName: '<b>x</b>', jobs: [job('j1', '<b>x</b>'), job('j2', long)] } })
    expect(email.html).not.toContain('<b>x</b>')
    expect(email.html).toContain('&lt;b&gt;x&lt;/b&gt;')
    expect(email.html).toContain('word-break:break-word')
  })

  it('explains a test email with no matches', () => {
    const email = jobAlertEmail({ emailId, siteUrl, payload: { alertId: 'a1', alertName: 'Cook', jobs: [], test: true } })
    expect(email.subject).toBe('[Test] No new jobs for “Cook” right now')
    expect(email.html).toContain('>No new jobs right now</h1>')
    expect(email.html).toContain('Test email: real alerts are only sent when something new matches.')
  })
})

describe('weekly summary email', () => {
  const payload = {
    weekKey: '2027-W01',
    posts: [{ id: 'p1', authorName: 'Sailor A', firstLine: 'A first line' }],
    jobs: [{ id: 'j1', title: 'Chief Officer', companyName: 'Example Shipping', label: 'Matches your rank' }],
    people: [{ slug: 'sailor-b', name: 'Sailor B', headline: 'Master', reason: '3 mutual connections' }],
    events: [{ id: 'e1', title: 'An event', when: 'Wed, 13 Jan, 6:00 pm' }],
    courses: [{ slug: 'a-course', title: 'A course', reason: 'Popular with deck officers' }],
  }

  it('renders each section in the shared frame with digest links and its own unsubscribe', () => {
    const email = weeklyDigestEmail({ emailId, siteUrl, payload })
    expect(email.subject).toBe('Your week on Sea N Shore')
    expect(email.html).toContain('email-logo-white-on-navy.png')
    expect(email.html).toContain('New posts, jobs, people, events and a course for you')
    for (const title of ['Posts you haven’t seen', 'Jobs for you', 'People you may know', 'Events', 'A course for you']) expect(email.html).toContain(title)
    for (const path of ['/posts/p1?src=digest', '/jobs/j1?src=digest', '/people/sailor-b?src=digest', '/events/e1?src=digest', '/learn/courses/a-course?src=digest', '/home?src=digest']) {
      expect(email.html).toContain(`href="${siteUrl}${path}"`)
    }
    expect(email.html).toContain('>Example Shipping</div>')
    expect(email.html).toContain('>Matches your rank</div>')
    expect(email.html).toContain('Turn off the weekly digest')
    expect(email.html).toContain(`href="${siteUrl}/email/unsubscribe?token=email-1"`)
    expect(email.text).toContain(`Chief Officer (Example Shipping · Matches your rank)\n${siteUrl}/jobs/j1?src=digest`)
    expect(email.text).toContain(`Open Sea N Shore: ${siteUrl}/home?src=digest`)
    expect(email.headers[1]).toEqual({ Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' })
  })

  it('leaves out empty sections and escapes names', () => {
    const email = weeklyDigestEmail({ emailId, siteUrl, payload: { ...payload, posts: [{ id: 'p1', authorName: '<b>x</b>', firstLine: '<b>x</b>' }], jobs: [], people: [], events: [], courses: [] } })
    expect(email.html).not.toContain('Jobs for you')
    expect(email.html).toContain('New posts for you')
    expect(email.html).not.toContain('<b>x</b>')
  })
})
