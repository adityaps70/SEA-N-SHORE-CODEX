import { describe, expect, it, vi } from 'vitest'
import { SITE_SETTING_DEFAULTS } from '@/features/site-settings/schemas'
import { createSubjectRegionLoader, loadPlanTrialSettings, loadTrialOffer } from './trial-offer'
import { countryIsIndia, memberOutsideIndia, organizationOutsideIndia } from './trial-region'

const profileId = '33333333-3333-4333-8333-333333333333'
const companyId = '55555555-5555-4555-8555-555555555555'
const member = { kind: 'profile' as const, profileId }
const organization = { kind: 'company' as const, companyId }
const AFTER = new Date('2027-01-05T06:00:00.000Z')

describe('outside India, for the auto-pay trial (owner 10 Dec)', () => {
  it('reads stored ISO codes, and a written name, as India or not', () => {
    expect(countryIsIndia('IN')).toBe(true)
    expect(countryIsIndia(' in ')).toBe(true)
    expect(countryIsIndia('India')).toBe(true)
    expect(countryIsIndia('PH')).toBe(false)
    for (const unknown of [null, undefined, '', '  ', 'XX', 'Atlantis']) expect(countryIsIndia(unknown)).toBeNull()
  })

  it('a member is in India when residence OR nationality is India, or neither is known', () => {
    expect(memberOutsideIndia({ countryOfResidence: 'AE', nationality: 'IN' })).toBe(false)
    expect(memberOutsideIndia({ countryOfResidence: 'IN', nationality: 'PH' })).toBe(false)
    expect(memberOutsideIndia({ countryOfResidence: null, nationality: null })).toBe(false)
    expect(memberOutsideIndia(null)).toBe(false)
    expect(memberOutsideIndia({ countryOfResidence: 'AE', nationality: null })).toBe(true)
    expect(memberOutsideIndia({ countryOfResidence: null, nationality: 'PH' })).toBe(true)
    expect(memberOutsideIndia({ countryOfResidence: 'GB', nationality: 'PH' })).toBe(true)
  })

  it('an organization is in India when its country is India or not known', () => {
    expect(organizationOutsideIndia('IN')).toBe(false)
    expect(organizationOutsideIndia(null)).toBe(false)
    expect(organizationOutsideIndia('SG')).toBe(true)
  })

  it('loads the member’s own countries or the organization’s country; any read error counts as India', async () => {
    const getOwnCountries = vi.fn(async () => ({ countryOfResidence: 'AE', nationality: 'PH' }))
    const query = vi.fn(async () => [{ country: 'SG' }])
    const loader = createSubjectRegionLoader({ getOwnCountries, query })
    await expect(loader(member)).resolves.toBe(true)
    expect(getOwnCountries).toHaveBeenCalledWith(profileId)
    await expect(loader(organization)).resolves.toBe(true)
    expect(query).toHaveBeenCalledWith(expect.stringContaining('from public.companies'), [companyId])

    const failing = createSubjectRegionLoader({
      getOwnCountries: async () => { throw new Error('column "nationality" does not exist') },
      query: async () => { throw new Error('column "country" does not exist') },
    })
    await expect(failing(member)).resolves.toBe(false)
    await expect(failing(organization)).resolves.toBe(false)
    await expect(createSubjectRegionLoader({ query: async () => [] })(organization)).resolves.toBe(false)
  })
})

describe('the billing page’s trial offer (owner 10 Dec)', () => {
  const noBilling = { trial: null, access: null, accessIsCurrent: false }

  it('falls back to the safe defaults when the setting cannot be read', async () => {
    await expect(loadPlanTrialSettings(async () => { throw new Error('down') })).resolves.toEqual(SITE_SETTING_DEFAULTS.plan_trials_2027)
  })

  it('offers the auto-pay trial from the switch date, and none outside India while that switch is off', async () => {
    const settings = async () => ({ ...SITE_SETTING_DEFAULTS.plan_trials_2027, refundWindow48h: true })
    await expect(loadTrialOffer(member, { now: AFTER, billing: noBilling, settings, outsideIndia: async () => false }))
      .resolves.toEqual({ offer: { kind: 'mandate', endsAt: new Date('2027-02-05T06:00:00.000Z') }, refundWindow48h: true })
    await expect(loadTrialOffer(member, { now: AFTER, billing: noBilling, settings, outsideIndia: async () => true }))
      .resolves.toMatchObject({ offer: { kind: 'none', reason: 'outside_india' } })
    // A region read error is India.
    await expect(loadTrialOffer(member, { now: AFTER, billing: noBilling, settings, outsideIndia: async () => { throw new Error('down') } }))
      .resolves.toMatchObject({ offer: { kind: 'mandate' } })
  })

  it('reads the subject’s billing when the page has not, and only a current plan counts', async () => {
    const getSubjectBilling = vi.fn(async () => ({
      trial: null, accessIsCurrent: false, checkout: null, pendingCheckout: null, payments: [],
      access: { id: 'a1', subject: member, planCode: 'creator_pro' as const, status: 'expired' as const, billingProvider: 'cashfree', providerSubscriptionId: 'snss_old', periodStartedAt: null, periodEndsAt: '2026-12-01T00:00:00.000Z', cancelAtPeriodEnd: true, createdAt: '', updatedAt: '' },
    }))
    const view = await loadTrialOffer(member, { now: AFTER, repository: { getSubjectBilling }, settings: async () => SITE_SETTING_DEFAULTS.plan_trials_2027, outsideIndia: async () => false })
    expect(getSubjectBilling).toHaveBeenCalledWith(member, AFTER)
    expect(view.offer).toMatchObject({ kind: 'mandate' })
  })
})
