import { describe, expect, it } from 'vitest'
import { FOUNDING_MEMBER_DEFAULT_ENDS_AT, foundingMemberPlanSchema, isSiteSettingKey, parseSiteSetting, SITE_SETTING_DEFAULTS } from '@/features/site-settings/schemas'
import {
  FOUNDING_MEMBER_PRICE_MINOR,
  FOUNDING_MEMBER_SEAT_HOLD_MINUTES,
  foundingMemberGstSplit,
  foundingOfferState,
  LIFETIME_BILLING_PROVIDER,
  seatHoldEndsAt,
} from './founding-member'
import { TRIAL_BILLING_PROVIDER } from './subscription-types'

/** Founding Member, Lifetime: the pure rules (the offer, the price and its GST, the settings). Placeholder data only. */

const NOW = new Date('2027-01-05T06:00:00.000Z')
const OPEN = { enabled: true, seatLimit: 50, endsAt: '2027-02-28T18:29:59.000Z' }

describe('Founding Member settings (site setting founding_member_plan)', () => {
  it('is off by default, with 10 places and the last date 31 March 2027, 11:59 PM India time', () => {
    expect(isSiteSettingKey('founding_member_plan')).toBe(true)
    expect(FOUNDING_MEMBER_DEFAULT_ENDS_AT).toBe(new Date('2027-03-31T23:59:00+05:30').toISOString())
    expect(SITE_SETTING_DEFAULTS.founding_member_plan).toEqual({ enabled: false, seatLimit: 10, endsAt: '2027-03-31T18:29:00.000Z' })
    expect(parseSiteSetting('founding_member_plan', undefined)).toEqual({ enabled: false, seatLimit: 10, endsAt: '2027-03-31T18:29:00.000Z' })
    // A saved value without an end date keeps none (and so cannot be switched on).
    expect(parseSiteSetting('founding_member_plan', {})).toEqual({ enabled: false, seatLimit: 10, endsAt: null })
  })

  it('reads anything damaged as the default, so a broken value never switches the offer on', () => {
    for (const damaged of [null, 'on', true, { enabled: 'yes' }, { enabled: true, seatLimit: 0, endsAt: OPEN.endsAt }, { enabled: true, seatLimit: 2.5, endsAt: OPEN.endsAt }, { enabled: true, seatLimit: 1001, endsAt: OPEN.endsAt }, { enabled: true, endsAt: 'next friday' }]) {
      expect(parseSiteSetting('founding_member_plan', damaged)).toEqual(SITE_SETTING_DEFAULTS.founding_member_plan)
    }
  })

  it('cannot be switched on without an end date', () => {
    const refused = foundingMemberPlanSchema.safeParse({ enabled: true, seatLimit: 50, endsAt: null })
    expect(refused.success).toBe(false)
    expect(refused.error?.issues[0]).toMatchObject({ path: ['endsAt'], message: 'Set the end date before switching the Founding Member plan on.' })
    expect(parseSiteSetting('founding_member_plan', { enabled: true, seatLimit: 50 })).toEqual(SITE_SETTING_DEFAULTS.founding_member_plan)
  })

  it('stores the end date as a UTC instant and accepts an IST offset', () => {
    expect(parseSiteSetting('founding_member_plan', { enabled: true, seatLimit: 50, endsAt: '2027-02-28T23:59:59+05:30' }))
      .toEqual({ enabled: true, seatLimit: 50, endsAt: '2027-02-28T18:29:59.000Z' })
    expect(parseSiteSetting('founding_member_plan', { enabled: false, seatLimit: 10, endsAt: null })).toEqual({ enabled: false, seatLimit: 10, endsAt: null })
  })
})

describe('is the Founding Member offer open', () => {
  it('is open while switched on, before the end date, under the limit, for a member without the plan', () => {
    expect(foundingOfferState({ settings: OPEN, now: NOW, seatsTaken: 49, alreadyMember: false }))
      .toEqual({ open: true, seatLimit: 50, seatsTaken: 49, seatsLeft: 1, endsAt: OPEN.endsAt })
  })

  it('is closed while the switch is off, whatever else is true, and says nothing else', () => {
    for (const seatsTaken of [0, 50, 500]) {
      for (const alreadyMember of [false, true]) {
        for (const endsAt of [null, OPEN.endsAt, '2026-01-01T00:00:00.000Z']) {
          expect(foundingOfferState({ settings: { enabled: false, seatLimit: 50, endsAt }, now: NOW, seatsTaken, alreadyMember }))
            .toEqual({ open: false, reason: 'switched_off' })
        }
      }
    }
    expect(foundingOfferState({ settings: SITE_SETTING_DEFAULTS.founding_member_plan, now: NOW, seatsTaken: 0, alreadyMember: false }))
      .toEqual({ open: false, reason: 'switched_off' })
  })

  it('closes at the end date (the end moment itself is closed)', () => {
    const endsAt = new Date(OPEN.endsAt)
    expect(foundingOfferState({ settings: OPEN, now: new Date(endsAt.getTime() - 1), seatsTaken: 0, alreadyMember: false }).open).toBe(true)
    expect(foundingOfferState({ settings: OPEN, now: endsAt, seatsTaken: 0, alreadyMember: false })).toEqual({ open: false, reason: 'ended' })
    expect(foundingOfferState({ settings: { ...OPEN, endsAt: null }, now: NOW, seatsTaken: 0, alreadyMember: false })).toEqual({ open: false, reason: 'no_end_date' })
  })

  it('closes when every place is taken, and when the limit is lowered below the places taken', () => {
    expect(foundingOfferState({ settings: OPEN, now: NOW, seatsTaken: 50, alreadyMember: false })).toEqual({ open: false, reason: 'sold_out' })
    expect(foundingOfferState({ settings: { ...OPEN, seatLimit: 10 }, now: NOW, seatsTaken: 12, alreadyMember: false })).toEqual({ open: false, reason: 'sold_out' })
  })

  it('is not offered to a member who already has it', () => {
    expect(foundingOfferState({ settings: OPEN, now: NOW, seatsTaken: 3, alreadyMember: true })).toEqual({ open: false, reason: 'already_member' })
  })
})

describe('Founding Member price', () => {
  it('is Rs 50,000 including 18% GST, split so the parts add up to the price', () => {
    expect(FOUNDING_MEMBER_PRICE_MINOR).toBe(5_000_000)
    const split = foundingMemberGstSplit()
    expect(split).toEqual({ amountMinor: 5_000_000, rateBasisPoints: 1800, taxableMinor: 4_237_288, gstMinor: 762_712 })
    expect(split.taxableMinor + split.gstMinor).toBe(FOUNDING_MEMBER_PRICE_MINOR)
  })

  it('holds a place for 30 minutes and marks lifetime access apart from trials', () => {
    expect(FOUNDING_MEMBER_SEAT_HOLD_MINUTES).toBe(30)
    expect(seatHoldEndsAt(NOW).toISOString()).toBe('2027-01-05T06:30:00.000Z')
    expect(LIFETIME_BILLING_PROVIDER).toBe('lifetime')
    expect(LIFETIME_BILLING_PROVIDER).not.toBe(TRIAL_BILLING_PROVIDER)
  })
})
