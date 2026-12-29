import { describe, expect, it } from 'vitest'
import { formatLifecycleDate } from './job-lifecycle'
import {
  APPLY_AFTER_JOINING_MESSAGE,
  JOINING_DATE_HINT,
  joiningPassedWarning,
  validateJobForm,
  validateJobPublish,
  type JobFormValues,
} from './job-form-rules'

/** Owner, 29 Dec 2026: the joining date and the last date to apply on the job form. Placeholder data only. */
const today = '2026-12-29'

function values(overrides: Partial<JobFormValues> = {}): JobFormValues {
  return {
    title: 'Second Officer',
    description: 'Second Officer for a product tanker on a six-month contract: navigation watch, passage planning, cargo duties and drills.',
    domain: 'sea',
    location: 'Singapore',
    regions: [],
    salaryMin: null,
    salaryMax: null,
    experienceMinYears: null,
    experienceMaxYears: null,
    joiningFrom: null,
    applyUntil: null,
    ...overrides,
  }
}

const both = (field: 'joiningFrom' | 'applyUntil') => ({ field, message: APPLY_AFTER_JOINING_MESSAGE })

describe('the last date to apply can’t be after the joining date (point 2)', () => {
  it('is a field error on both dates for a new job or a draft being published', () => {
    const result = validateJobForm(values({ joiningFrom: '2027-01-10', applyUntil: '2027-01-12' }), { today })
    expect(result.errors).toEqual([both('joiningFrom'), both('applyUntil')])
    expect(APPLY_AFTER_JOINING_MESSAGE).toBe('People can’t apply after the joining date. Change one of the dates.')
  })

  it('allows the same day, an earlier last date, and either date left empty', () => {
    for (const dates of [
      { joiningFrom: '2027-01-10', applyUntil: '2027-01-10' },
      { joiningFrom: '2027-01-10', applyUntil: '2027-01-05' },
      { joiningFrom: null, applyUntil: '2027-01-12' },
      { joiningFrom: '2027-01-10', applyUntil: null },
    ]) {
      const result = validateJobForm(values(dates), { today })
      expect(result.errors, JSON.stringify(dates)).toEqual([])
      expect(result.warnings, JSON.stringify(dates)).toEqual([])
    }
  })

  it('compares with the end of an older job’s joining window', () => {
    const saved = { today, savedJoiningFrom: '2027-01-01', savedApplyUntil: '2027-01-05', joiningUntil: '2027-01-20' }
    expect(validateJobForm(values({ joiningFrom: '2027-01-01', applyUntil: '2027-01-15' }), saved).errors).toEqual([])
    expect(validateJobForm(values({ joiningFrom: '2027-01-01', applyUntil: '2027-01-25' }), saved).errors).toEqual([both('joiningFrom'), both('applyUntil')])
    // A new joining date replaces the window (its joining-until date is cleared on save), so it is compared alone.
    expect(validateJobForm(values({ joiningFrom: '2027-01-08', applyUntil: '2027-01-15' }), saved).errors).toEqual([both('joiningFrom'), both('applyUntil')])
  })

  it('keeps a saved job with such dates editable: unchanged they warn, changing either one makes them an error', () => {
    const saved = { today, savedJoiningFrom: '2027-01-10', savedApplyUntil: '2027-01-12' }
    const unchanged = validateJobForm(values({ joiningFrom: '2027-01-10', applyUntil: '2027-01-12' }), saved)
    expect(unchanged.errors).toEqual([])
    expect(unchanged.warnings).toEqual([both('joiningFrom'), both('applyUntil')])
    expect(validateJobForm(values({ joiningFrom: '2027-01-10', applyUntil: '2027-01-14' }), saved).errors).toEqual([both('joiningFrom'), both('applyUntil')])
    expect(validateJobForm(values({ joiningFrom: '2027-01-11', applyUntil: '2027-01-12' }), saved).errors).toEqual([both('joiningFrom'), both('applyUntil')])
  })

  it('blocks publishing, sorted with the other problems in form order', () => {
    const result = validateJobPublish(values({ summary: 'Tanker', joiningFrom: '2027-01-10', applyUntil: '2027-01-12', salaryMin: 9, salaryMax: 8 }), { today, requireDepartment: false })
    expect(result.errors.map((issue) => issue.field)).toEqual(['joiningFrom', 'applyUntil', 'salaryMax'])
  })
})

describe('a live job whose joining date has passed (point 3)', () => {
  const saved = { today, savedJoiningFrom: '2026-12-28', savedApplyUntil: null, live: true }

  it('warns, without blocking other edits', () => {
    const result = validateJobPublish(values({ summary: 'Tanker', joiningFrom: '2026-12-28' }), { ...saved, requireDepartment: false })
    expect(result.errors).toEqual([])
    expect(result.warnings).toEqual([{ field: 'joiningFrom', message: joiningPassedWarning('2026-12-28') }])
    expect(joiningPassedWarning('2026-12-28')).toBe(`The joining date (${formatLifecycleDate('2026-12-28')}) has passed, so this job is closed to applications. Choose a new joining date to reopen it, or leave it empty.`)
  })

  it('shows that warning first on the joining date of the reported job (31 Dec / 28 Dec on 29 Dec), still without an error', () => {
    const result = validateJobForm(values({ joiningFrom: '2026-12-28', applyUntil: '2026-12-31' }), { ...saved, savedApplyUntil: '2026-12-31' })
    expect(result.errors).toEqual([])
    expect(result.warnings[0]).toEqual({ field: 'joiningFrom', message: joiningPassedWarning('2026-12-28') })
    expect(result.warnings).toContainEqual(both('applyUntil'))
  })

  it('says nothing for a joining date still ahead, a draft or archived job, or a cleared date', () => {
    expect(validateJobForm(values({ joiningFrom: '2026-12-29' }), { ...saved, savedJoiningFrom: '2026-12-29' }).warnings).toEqual([])
    expect(validateJobForm(values({ joiningFrom: '2026-12-28' }), { ...saved, live: false }).warnings).toEqual([])
    expect(validateJobForm(values({ joiningFrom: null }), saved).warnings).toEqual([])
  })

  it('still refuses a newly typed joining date in the past', () => {
    const result = validateJobForm(values({ joiningFrom: '2026-12-27' }), saved)
    expect(result.errors).toEqual([{ field: 'joiningFrom', message: 'The joining date can’t be in the past. Pick today or a later date.' }])
    expect(result.warnings).toEqual([])
  })
})

describe('the hint under Joining date (point 4)', () => {
  it('reads as the owner wrote it', () => {
    expect(JOINING_DATE_HINT).toBe('Applications close after this date. Leave empty if it is not fixed.')
  })
})
