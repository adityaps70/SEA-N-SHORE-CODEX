import { describe, expect, it } from 'vitest'
import type { AccessContext } from '@/features/access/policy'
import { canApplyToOpportunities, canBrowseOpportunities, canListOpportunities, managesOrganization } from './access'
import { rupeeRange, shortRupees } from './options'
import { publicOfferWarnings } from './public-offer-warnings'
import { missingForReview, parseListing, readListingForm, readRegions } from './schemas'
import { REGISTRATION_ERRORS } from './wording'
import { FAKE_CIN, FAKE_GSTIN, FAKE_LLPIN, FAKE_UDYAM, listingContent } from './test-fixtures'

const membership = (overrides: Partial<AccessContext['organizationMemberships'][number]> = {}) =>
  ({ companyId: 'org', plan: 'free', role: 'member', verified: true, unclaimed: false, ...overrides }) as AccessContext['organizationMemberships'][number]
const access = (overrides: Partial<AccessContext> = {}) => ({ accountActive: true, personalPlan: 'free', organizationMemberships: [], ...overrides }) as Pick<AccessContext, 'accountActive' | 'personalPlan' | 'organizationMemberships'>

describe('who can browse and who can apply', () => {
  const NONE = { paid: false, approvedFromMonthly: false }
  const PAID = { ...NONE, paid: true }
  const APPROVED = { ...NONE, approvedFromMonthly: true }
  const everyOrganizationPro = (['owner', 'administrator', 'member'] as const).map((role) => membership({ role, plan: 'organization_pro' }))

  it('lets every active account browse, on any plan, and no restricted one', () => {
    expect(canBrowseOpportunities(access())).toBe(true)
    expect(canBrowseOpportunities(access({ accountActive: false, personalPlan: 'creator_pro' }))).toBe(false)
  })

  it.each([
    ['a free member', access(), NONE, false],
    ['Creator Pro that is monthly, a trial or not paid yet', access({ personalPlan: 'creator_pro' }), NONE, false],
    ['Organization Pro, for owners, administrators and members', access({ organizationMemberships: everyOrganizationPro }), NONE, false],
    ['a paid yearly Creator Pro plan', access({ personalPlan: 'creator_pro' }), PAID, true],
    ['a paying monthly member whose yearly auto-pay is approved', access({ personalPlan: 'creator_pro' }), APPROVED, true],
    ['a restricted account with a paid yearly plan', access({ accountActive: false, personalPlan: 'creator_pro' }), PAID, false],
    ['a restricted account with an approved yearly plan', access({ accountActive: false, personalPlan: 'creator_pro' }), APPROVED, false],
  ])('applying: %s', (_name, context, yearly, allowed) => expect(canApplyToOpportunities(context, yearly)).toBe(allowed))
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

  it('takes an LLPIN, or another registration by its type and number', () => {
    for (const typed of ['AAA-0000', 'aaa 0000', 'AAA0000']) expect(form({ llpin: typed })).toMatchObject({ ok: true, content: { llpin: FAKE_LLPIN } })
    for (const typed of ['AA-0000', 'AAA-00000', '0000-AAA']) expect(form({ llpin: typed })).toMatchObject({ ok: false, fieldErrors: { llpin: [REGISTRATION_ERRORS.llpin] } })
    expect(form({ registrationType: ' Udyam ', registrationNumber: 'udyam-xx-00-0000000' })).toMatchObject({ ok: true, content: { registrationType: 'Udyam', registrationNumber: FAKE_UDYAM } })
    for (const number of ['123/2020', '2019/12345678', '000012345678', 'KA/BLR/0123', '12345678901234']) {
      expect(form({ registrationType: 'Partnership firm registration', registrationNumber: number }), number).toMatchObject({ ok: true, content: { registrationNumber: number } })
    }
    for (const number of ['ABC', '12_34', '1', '१२३४']) expect(form({ registrationNumber: number }), number).toMatchObject({ ok: false, fieldErrors: { registrationNumber: [REGISTRATION_ERRORS.numberInvalid] } })
    expect(form({ registrationNumber: FAKE_GSTIN })).toMatchObject({ ok: false, fieldErrors: { registrationNumber: [REGISTRATION_ERRORS.useGst] } })
  })

  it('never takes an Aadhaar number or a PAN, however it is written', () => {
    for (const number of ['234567890123', '2345 6789 0123', '2345-6789-0123', '2345/6789/0123', '２３４５６７８９０１２３', 'NO. 2345 6789 0123', '2345 6789 0123 4567', 'AAAPA0000A', 'aaapa 0000 a', 'AAAPA-0000-A', 'AAACA0000A', 'PAN AAAPA0000A']) {
      expect(form({ registrationType: 'Udyam', registrationNumber: number }), number).toMatchObject({ ok: false, fieldErrors: { registrationNumber: [REGISTRATION_ERRORS.identity] } })
      expect(form({ registrationType: `Udyam ${number}` }), number).toMatchObject({ ok: false, fieldErrors: { registrationType: [expect.any(String)] } })
    }
    for (const type of ['Aadhaar', 'aadhar card', 'Adhaar no', 'PAN', 'P.A.N.', 'Pan-card', 'PANcard', 'Passport', 'Voter ID']) {
      expect(form({ registrationType: type, registrationNumber: '123/2020' }), type).toMatchObject({ ok: false, fieldErrors: { registrationType: [REGISTRATION_ERRORS.identity] } })
    }
    for (const type of ['Company registration', 'Panchayat trade licence', 'Shop and establishment licence', 'Import Export Code (IEC)']) expect(form({ registrationType: type }), type).toMatchObject({ ok: true })
  })

  it('lists cities once, by line or comma', () => {
    expect(readRegions('Example Bay\nexample bay,  Placeholder   City ,\n')).toEqual(['Example Bay', 'Placeholder City'])
  })

  it('needs one registration, and the tick, before a review', () => {
    const complete = listingContent({ contactProfileId: crypto.randomUUID() })
    expect(missingForReview(complete)).toEqual({})
    expect(missingForReview({ ...complete, cin: null, gstin: FAKE_GSTIN })).toEqual({})
    expect(Object.keys(missingForReview({ ...complete, cin: null, notAnOfferConfirmed: false }))).toEqual(['registrationKind', 'notAnOfferConfirmed'])
    const none = { ...complete, cin: null }
    expect(missingForReview({ ...none, llpin: FAKE_LLPIN })).toEqual({})
    expect(missingForReview({ ...none, registrationType: 'Udyam', registrationNumber: FAKE_UDYAM })).toEqual({})
    expect(Object.keys(missingForReview({ ...none, registrationType: 'Udyam' }))).toEqual(['registrationNumber'])
    expect(Object.keys(missingForReview({ ...none, registrationNumber: FAKE_UDYAM }))).toEqual(['registrationType'])
  })

  it('writes money the Indian way', () => {
    expect(rupeeRange(100_000, 250_000)).toBe('₹1,00,000 to ₹2,50,000')
    expect([rupeeRange(null, null), rupeeRange(5000, null), rupeeRange(null, 5000), rupeeRange(5000, 5000)]).toEqual([null, 'From ₹5,000', 'Up to ₹5,000', '₹5,000'])
    expect([shortRupees(500_000), shortRupees(10_000_000)]).toEqual(['₹5 lakh', '₹1 crore'])
  })
})
