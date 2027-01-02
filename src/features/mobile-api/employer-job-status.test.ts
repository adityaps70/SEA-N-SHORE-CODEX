import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isMobileNotificationType } from './notifications'

/**
 * Owner, 29 Dec 2026 (point 6): the employer's pages now say when a live job is closed by its joining date or last
 * date to apply (job-lifecycle.ts jobClosedNotice / jobStatusPresentation), and the job form checks the two dates
 * against each other (job-form-rules.ts). The mobile API (v1) has no employer job screens: it never returns a job as
 * its employer sees it and never saves one, so there is nothing there to change. This test keeps it that way on
 * purpose: when an employer route is added, it must return those same words and checks (`…For(user)` code inside
 * withMobileAuth, never the website's server actions), and this test is the reminder.
 */
function files(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return files(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

const EMPLOYER_MODULES = /from '[^']*\/(hiring-repository|hiring-actions|job-form-rules)'/

describe('mobile API and the employer’s job status', () => {
  it('has no route that returns or saves a job as its employer (so no status or date messages to carry yet)', () => {
    const app = [...files('src/app/api/mobile/v1'), ...files('src/features/mobile-api')]
    expect(app.length).toBeGreaterThan(50)
    const employer = app.filter((path) => {
      const source = readFileSync(path, 'utf8')
      return EMPLOYER_MODULES.test(source) || /jobStatusPresentation|jobClosedNotice|validateJobPublish|hiringRepository/.test(source)
    })
    expect(employer, 'an employer job route must return jobClosedNotice’s words and run the job-form-rules date checks').toEqual([])
  })

  it('keeps the employer’s "job closes soon" notice on the website, as the app’s list leaves out creator tools', () => {
    expect(isMobileNotificationType('job_closing_soon')).toBe(false)
    expect(isMobileNotificationType('job_alert_match')).toBe(true)
  })
})
