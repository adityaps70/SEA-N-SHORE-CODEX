import { describe, expect, it } from 'vitest'
import { indiaEndsOn, indiaToday, parsePrivateTrainingForm, switchOnFormDefaults, usageLevel } from './private-training-admin-rules'

const now = new Date('2026-12-29T10:00:00Z')

describe('the private training form', () => {
  it('starts with the staff limit, video hours and end date empty', () => {
    expect(switchOnFormDefaults()).toEqual({ staffLimit: '', videoHoursLimit: '', activeCourseLimit: '40', dailyInviteLimit: '300', endsOn: '' })
  })

  it('requires every field, within the database ranges, and an end date after today', () => {
    const empty = parsePrivateTrainingForm({ staffLimit: '', videoHoursLimit: ' ', activeCourseLimit: '40', dailyInviteLimit: '300', endsOn: '' }, now)
    expect(empty).toEqual({
      ok: false,
      errors: { staffLimit: 'Enter the staff limit.', videoHoursLimit: 'Enter the video hours limit.', endsOn: 'Enter the end date.' },
    })
    const wrong = parsePrivateTrainingForm({ staffLimit: '10001', videoHoursLimit: '2.5', activeCourseLimit: '0', dailyInviteLimit: '501', endsOn: '2026-12-29' }, now)
    expect(wrong).toEqual({
      ok: false,
      errors: {
        staffLimit: 'The staff limit must be between 1 and 10,000.',
        videoHoursLimit: 'The video hours limit must be a whole number.',
        activeCourseLimit: 'The active course limit must be between 1 and 1,000.',
        dailyInviteLimit: 'The daily invitation limit must be between 1 and 500.',
        endsOn: 'The end date must be after today.',
      },
    })
    expect(parsePrivateTrainingForm({ staffLimit: '120', videoHoursLimit: '30', activeCourseLimit: '40', dailyInviteLimit: '500', endsOn: '2027-02-30' }, now))
      .toMatchObject({ ok: false, errors: { endsOn: 'Enter the end date as a date.' } })
  })

  it('accepts a complete form', () => {
    expect(parsePrivateTrainingForm({ staffLimit: '120', videoHoursLimit: 30, activeCourseLimit: '40', dailyInviteLimit: '500', endsOn: '2026-12-30' }, now)).toEqual({
      ok: true,
      limits: { staffLimit: 120, videoHoursLimit: 30, activeCourseLimit: 40, dailyInviteLimit: 500, endsOn: '2026-12-30' },
    })
  })
})

describe('dates in India time', () => {
  it('reads today and a stored end as India dates', () => {
    expect(indiaToday(new Date('2026-12-29T19:00:00Z'))).toBe('2026-12-30')
    expect(indiaEndsOn('2099-06-30T18:30:00.000Z')).toBe('2099-06-30')
  })
})

describe('usage warnings', () => {
  it('warns at 80% and at 100%', () => {
    expect(usageLevel(79, 100)).toBe('ok')
    expect(usageLevel(80, 100)).toBe('near')
    expect(usageLevel(100, 100)).toBe('full')
    expect(usageLevel(120, 100)).toBe('full')
    expect(usageLevel(5, null)).toBe('ok')
  })
})
