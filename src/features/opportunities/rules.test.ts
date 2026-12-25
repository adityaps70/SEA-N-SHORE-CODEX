import { describe, expect, it } from 'vitest'
import type { AccessContext } from '@/features/access/policy'
import { canBrowseOpportunities, canListOpportunities, managesOrganization } from './access'
import { rupeeRange, shortRupees } from './options'
import { publicOfferWarnings } from './public-offer-warnings'
import { missingForReview, parseListing, readListingForm, readRegions } from './schemas'
import { FAKE_CIN, FAKE_GSTIN, listingContent } from './test-fixtures'

const membership = (overrides: Partial<AccessContext['organizationMemberships'][number]> = {}) =>
  ({ companyId: 'org', plan: 'free', role: 'member', verified: true, unclaimed: false, ...overrides }) as AccessContext['organizationMemberships'][number]
const access = (overrides: Partial<AccessContext> = {}) => ({ accountActive: true, personalPlan: 'free', organizationMemberships: [], ...overrides }) as Pick<AccessContext, 'accountActive' | 'personalPlan' | 'organizationMemberships'>

describe('who can browse', () => {
  it.each([
    ['a free member', access(), false],
    ['a member with the paid personal plan, or its trial', access({ personalPlan: 'creator_pro' }), true],
    ['an ordinary member of an organization on Organization Pro', access({ organizationMemberships: [membership({ plan: 'organization_pro' })] }), true],
    ['the owner of an organization on the free plan', access({ organizationMemberships: [membership({ role: 'owner' })] }), false],
    ['a restricted or suspended account with a paid plan', access({ accountActive: false, personalPlan: 'creator_pro' }), false],
  ])('%s', (_name, context, allowed) => expect(canBrowseOpportunities(context)).toBe(allowed))
})

describe('who can list', () => {
  it.each([
    ['owner', membership({ role: 'owner' }), true],
    ['administrator', membership({ role: 'administrator' }), true],
    ['recruiter', membership({ role: 'recruiter' }), false],
    ['member', membership(), false],
    ['owner, not verified', membership({ role: 'owner', verified: false }), false],
    ['owner, unclaimed page', membership({ role: 'owner', unclaimed: true }), false],
  ])('%s', (_name, entry, allowed) => expect(canListOpportunities(access({ organizationMemberships: [entry] }), 'org')).toBe(allowed))

  it('only for that organization, and only with an active account', () => {
    expect(canListOpportunities(access({ organizationMemberships: [membership({ role: 'owner' })] }), 'other')).toBe(false)
    expect(canListOpportunities(access({ accountActive: false, organizationMemberships: [membership({ role: 'owner' })] }), 'org')).toBe(false)
    expect(managesOrganization(access({ organizationMemberships: [membership({ role: 'owner', verified: false })] }), 'org')).toBe(true)
  })
})

describe('words that suggest shares or a promised outcome', () => {
  it.each([
    'Buy shares in our company', 'We offer 10% equity', 'guaranteed returns every month', 'Fixed monthly returns', 'Profit guaranteed', 'Returns are assured',
    'Looking for an investor', 'Pre-IPO round', 'raise funds for the next outlet', 'A 20% stake for partners', 'Assured income of ₹1 lakh', 'risk-free income', 'शेयर खरीदें',
  ])('flags “%s”', (text) => expect(publicOfferWarnings([text])).not.toEqual([]))

  it.each(['The owner shares the workshop with partners', 'We share our supplier list', 'Free training for four staff members', 'Marketing support in every city'])('leaves “%s” alone', (text) => {
    expect(publicOfferWarnings([text])).toEqual([])
  })
})

describe('the listing form', () => {
  const form = (fields: Record<string, string>) => {
    const data = new FormData()
    for (const [key, value] of Object.entries({ opportunityType: 'franchise', ...fields })) data.set(key, value)
    return parseListing(readListingForm(data))
  }

  it('reads rupees as people write them, and refuses anything that is not a whole number', () => {
    expect(form({ joiningFeeFrom: '₹ 5,00,000', joiningFeeTo: '' })).toMatchObject({ ok: true, content: { joiningFeeFrom: 500_000, joiningFeeTo: null } })
    for (const amount of ['5 lakh', '-5', '10.50', '999999999999']) expect(form({ setupCostFrom: amount })).toMatchObject({ ok: false, fieldErrors: { setupCostFrom: [expect.any(String)] } })
    expect(form({ yearlyCostFrom: '10', yearlyCostTo: '5' })).toMatchObject({ ok: false, fieldErrors: { yearlyCostTo: [expect.stringContaining('lower')] } })
  })

  it('checks the shape of the CIN and the GST number', () => {
    expect(form({ cin: FAKE_CIN.toLowerCase(), gstin: FAKE_GSTIN })).toMatchObject({ ok: true, content: { cin: FAKE_CIN, gstin: FAKE_GSTIN } })
    expect(form({ cin: '123', gstin: 'ABC' })).toMatchObject({ ok: false, fieldErrors: { cin: [expect.any(String)], gstin: [expect.any(String)] } })
  })

  it('lists cities once, by line or comma', () => {
    expect(readRegions('Example Bay\nexample bay,  Placeholder   City ,\n')).toEqual(['Example Bay', 'Placeholder City'])
  })

  it('needs one of the CIN and the GST number, and the tick, before a review', () => {
    const complete = listingContent({ contactProfileId: crypto.randomUUID() })
    expect(missingForReview(complete)).toEqual({})
    expect(missingForReview({ ...complete, cin: null, gstin: FAKE_GSTIN })).toEqual({})
    expect(Object.keys(missingForReview({ ...complete, cin: null, notAnOfferConfirmed: false }))).toEqual(['cin', 'notAnOfferConfirmed'])
  })

  it('writes money the Indian way', () => {
    expect(rupeeRange(100_000, 250_000)).toBe('₹1,00,000 to ₹2,50,000')
    expect([rupeeRange(null, null), rupeeRange(5000, null), rupeeRange(null, 5000), rupeeRange(5000, 5000)]).toEqual([null, 'From ₹5,000', 'Up to ₹5,000', '₹5,000'])
    expect([shortRupees(500_000), shortRupees(10_000_000)]).toEqual(['₹5 lakh', '₹1 crore'])
  })
})
