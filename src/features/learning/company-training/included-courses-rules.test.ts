import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { checkoutBlocker, type LockedCourse } from '../course-payment-repository'
import { effectiveAccessExpiresSql, includedEnrollmentAccessSql, includedSeatKeepsOwnEnrollmentOpenSql, includedSeatOpenSql, learnerCourseAccessSql, PLATFORM_COURSES_SETTING_KEY } from '../course-publication'
import { enrollmentAccessOpenSql } from '../course-access'
import { parseSiteSetting, SITE_SETTING_DEFAULTS } from '@/features/site-settings/schemas'
import { includedGivenMessage, includedRefusalMessage, platformCoursesStatus } from './included-courses-rules'

/** Our own public courses free for staff (owner, 30 Dec 2026): the pure rules, the access SQL and the purchase rule. */

const course: LockedCourse = {
  id: '11111111-1111-4111-8111-111111111111', title: 'Placeholder Course', visible: true, isManager: false, accessType: 'paid',
  price: { amountMinor: 49_900, listPriceMinor: 49_900, discountPriceMinor: null, currency: 'INR' }, currency: 'INR',
  companyId: '22222222-2222-4222-8222-222222222222', mentorId: null, sellerProfileId: null, batchMode: 'self_paced',
}

describe('the site setting that names our own organization (rule 6)', () => {
  it('is empty by default, so nothing is included', () => {
    expect(SITE_SETTING_DEFAULTS.platform_courses_company).toEqual({ companyId: null })
    expect(parseSiteSetting('platform_courses_company', undefined)).toEqual({ companyId: null })
    expect(parseSiteSetting('platform_courses_company', { companyId: 'not-an-id' })).toEqual({ companyId: null })
    expect(PLATFORM_COURSES_SETTING_KEY).toBe('platform_courses_company')
  })
})

describe('access is checked in the shared helpers every path uses (rule 2)', () => {
  it('puts the free-seat check into the learner course access and the enrolment access period', () => {
    expect(learnerCourseAccessSql()).toContain(includedEnrollmentAccessSql('enrollment'))
    expect(enrollmentAccessOpenSql()).toContain(includedEnrollmentAccessSql('enrollment'))
    expect(enrollmentAccessOpenSql('e')).toContain('e.company_included_seat_id is null')
  })

  it('checks the seat, the plan and its switch, our own organization and the staff list, never a daily job', () => {
    const sql = includedSeatOpenSql('course.id', 'enrollment.learner_id')
    expect(sql).toContain("included_seat.status = 'assigned'")
    expect(sql).toContain('includes_platform_courses')
    expect(sql).toContain('private_training.enabled')
    expect(sql).toContain('private_training.ends_at > now()')
    expect(sql).toContain(`platform_setting.key = '${PLATFORM_COURSES_SETTING_KEY}'`)
    expect(sql).toContain("included_staff.status in ('active', 'withdrawn')")
    // Rule 4 and 5: neither the course's price nor its archived state is part of the seat check.
    expect(sql).not.toMatch(/included_course\.(status|access_type|price_minor)/)
  })

  it('change A: opens an own enrolment whose period ran out only through an open seat, never a revoked one', () => {
    expect(enrollmentAccessOpenSql()).toContain(includedSeatKeepsOwnEnrollmentOpenSql('enrollment'))
    const sql = includedSeatKeepsOwnEnrollmentOpenSql('enrollment')
    expect(sql).toContain("enrollment.status in ('active', 'completed')")
    expect(sql).toContain('enrollment.company_included_seat_id is null')
    expect(sql).toContain(includedSeatOpenSql('enrollment.course_id', 'enrollment.learner_id'))
    // Reads show no end date only while the seat keeps a period that ran out open; nothing is written.
    expect(effectiveAccessExpiresSql('enrollment')).toMatch(/^\(case when enrollment\.access_expires_at is not null and enrollment\.access_expires_at <= now\(\)/)
  })

  it('leaves a free course open whatever the seat (the price test is outside the seat check)', () => {
    expect(includedEnrollmentAccessSql('enrollment')).toContain("not (included_access_course.access_type = 'paid' and included_access_course.price_minor > 0)")
  })
})

describe('a member whose free seat ended can buy the course', () => {
  it('does not treat a free seat’s enrolment as their own purchase', () => {
    const enrollment = { id: 'e1', status: 'active', enrollment_source: 'trainer', access_expires_at: null, company_included_seat_id: '33333333-3333-4333-8333-333333333333' }
    expect(checkoutBlocker(course, enrollment, ['INR'])).toBeNull()
    expect(checkoutBlocker(course, { ...enrollment, company_included_seat_id: null }, ['INR'])).toBe('already_enrolled')
  })
})

describe('wording', () => {
  it('says what happened in plain words', () => {
    expect(includedGivenMessage({ given: 2, alreadyHad: 0, refused: [] })).toBe('Given to 2 people. They can open it now.')
    expect(includedGivenMessage({ given: 1, alreadyHad: 1, refused: [includedRefusalMessage('included_learner_not_staff')] })).toBe(
      'Given to 1 person. They can open it now. 1 person already had the course. Their own access is unchanged; your report shows their progress from today. 1 person skipped: This person is not on your staff list, or has not accepted the current sharing terms yet.',
    )
    expect(platformCoursesStatus('none')).toBe('Not set. Nothing is included.')
    expect(includedRefusalMessage('included_off')).toBe('Sea N Shore’s courses are not included in your plan right now. Contact Sea N Shore to include them.')
  })
})

describe('letting an ended enrolment back in under a free seat (final rule, 30 Dec 2026)', () => {
  it('writes only the enrolment and the free seat, never a payment, refund, earning or tax table', () => {
    const source = readFileSync('src/features/learning/company-training/included-seat-reopen.ts', 'utf8').replace(/^\s*(\*|\/\/).*$/gm, '')
    expect(source.match(/update public\.(\w+)/g)).toEqual(['update public.learning_enrollments', 'update public.company_training_included_seats'])
    expect(source).not.toMatch(/course_payment_orders|tax_|seller_earnings|payout|refund/)
    expect(source).toContain('payment_order_id = null, plan_id = null, access_expires_at = null')
  })
})
