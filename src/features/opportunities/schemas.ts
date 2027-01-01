import { z } from 'zod'
import { isValidGstin, normaliseGstin } from '@/features/tax/gst'
import { plainFieldErrors, type PlainFieldErrors } from '@/lib/validation/plain-messages'
import { LIMITS, OPPORTUNITY_SECTORS, OPPORTUNITY_TYPES, REPORT_REASONS } from './options'
import { hasRegistration, looksLikeIdentityNumber, namesIdentityPaper } from './registration'
import { FIELD_LABELS, OPPORTUNITY_NOTICE_VERSION, REGISTRATION_ERRORS } from './wording'

const text = (max: number) => z.string().trim().max(max, { error: `Use at most ${max.toLocaleString('en-IN')} characters.` })

/** "5,00,000", "₹ 500000" or empty. Whole rupees only. */
const rupees = z
  .union([z.string(), z.number(), z.null()])
  .transform((value, context) => {
    if (value === null) return null
    const cleaned = String(value).replace(/[₹,\s]/g, '')
    if (!cleaned) return null
    if (!/^\d+$/.test(cleaned)) {
      context.addIssue({ code: 'custom', message: 'Enter a whole number of rupees, for example 500000.' })
      return z.NEVER
    }
    const amount = Number(cleaned)
    if (amount > LIMITS.money) {
      context.addIssue({ code: 'custom', message: 'This amount is too large.' })
      return z.NEVER
    }
    return amount
  })

const CIN_PATTERN = /^[LU][0-9]{5}[A-Z]{2}[0-9]{4}[A-Z]{3}[0-9]{6}$/
const normaliseCode = (value: string) => value.replace(/[\s-]+/g, '').toUpperCase()

const cin = z.string().nullable().transform((value, context) => {
  const code = normaliseCode(value ?? '')
  if (!code) return null
  if (!CIN_PATTERN.test(code)) {
    context.addIssue({ code: 'custom', message: REGISTRATION_ERRORS.cin })
    return z.NEVER
  }
  return code
})

const gstin = z.string().nullable().transform((value, context) => {
  const code = normaliseGstin(value ?? '')
  if (!code) return null
  if (!isValidGstin(code)) {
    context.addIssue({ code: 'custom', message: REGISTRATION_ERRORS.gstin })
    return z.NEVER
  }
  return code
})

/** Stored as AAA-0000, however it was typed. */
const llpin = z.string().nullable().transform((value, context) => {
  const code = normaliseCode(value ?? '')
  if (!code) return null
  if (!/^[A-Z]{3}[0-9]{4}$/.test(code)) {
    context.addIssue({ code: 'custom', message: REGISTRATION_ERRORS.llpin })
    return z.NEVER
  }
  return `${code.slice(0, 3)}-${code.slice(3)}`
})

const oneLine = (value: string | null) => (value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim()

const registrationType = z.string().nullable().transform((value, context) => {
  const text = oneLine(value)
  if (!text) return null
  const problem = text.length > LIMITS.registrationType ? `Use at most ${LIMITS.registrationType} characters.`
    : namesIdentityPaper(text) || looksLikeIdentityNumber(text) ? REGISTRATION_ERRORS.identity
      : !/^[\p{L}\p{M}0-9 .,&'’()/-]+$/u.test(text) || !/\p{L}/u.test(text) ? REGISTRATION_ERRORS.typeInvalid : null
  if (problem) {
    context.addIssue({ code: 'custom', message: problem })
    return z.NEVER
  }
  return text
})

const registrationNumber = z.string().nullable().transform((value, context) => {
  const code = oneLine(value).toUpperCase().replace(/[\u2010-\u2015]/g, '-')
  if (!code) return null
  const problem = code.length > LIMITS.registrationNumber ? `Use at most ${LIMITS.registrationNumber} characters.`
    : isValidGstin(normaliseGstin(code)) ? REGISTRATION_ERRORS.useGst
      : looksLikeIdentityNumber(code) ? REGISTRATION_ERRORS.identity
        : !/^[A-Z0-9][A-Z0-9 ./()-]+$/.test(code) || !/[0-9]/.test(code) ? REGISTRATION_ERRORS.numberInvalid : null
  if (problem) {
    context.addIssue({ code: 'custom', message: problem })
    return z.NEVER
  }
  return code
})

/** One city or region per line, or separated by commas. Repeats are dropped. */
export function readRegions(value: string): string[] {
  const seen = new Set<string>()
  return value.split(/[\n,]/).map((entry) => entry.replace(/\s+/g, ' ').trim()).filter((entry) => {
    const key = entry.toLocaleLowerCase('en')
    if (!entry || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const MONEY_PAIRS = [
  ['joiningFeeFrom', 'joiningFeeTo'],
  ['setupCostFrom', 'setupCostTo'],
  ['yearlyCostFrom', 'yearlyCostTo'],
] as const

/** What a draft may hold: anything can still be empty, but what is filled in must be valid. */
export const listingDraftSchema = z.object({
  opportunityType: z.enum(OPPORTUNITY_TYPES, { error: 'Choose the type of opportunity.' }),
  title: text(LIMITS.title),
  summary: text(LIMITS.summary),
  sector: z.union([z.literal(''), z.enum(OPPORTUNITY_SECTORS)], { error: 'Choose a sector from the list.' }),
  regions: z.array(z.string().trim().min(1).max(LIMITS.region, { error: `Each city or region can have at most ${LIMITS.region} characters.` }))
    .max(LIMITS.regions, { error: `Add at most ${LIMITS.regions} cities or regions.` }),
  contactProfileId: z.uuid({ error: 'Choose a contact person from the list.' }).nullable(),
  trackRecord: text(LIMITS.longText),
  partnerGets: text(LIMITS.longText),
  joiningFeeFrom: rupees,
  joiningFeeTo: rupees,
  setupCostFrom: rupees,
  setupCostTo: rupees,
  yearlyCostFrom: rupees,
  yearlyCostTo: rupees,
  moneyNote: text(LIMITS.moneyNote),
  earningsModel: text(LIMITS.longText),
  launchSteps: text(LIMITS.longText),
  cin,
  llpin,
  gstin,
  registrationType,
  registrationNumber,
  notAnOfferConfirmed: z.boolean(),
}).superRefine((value, context) => {
  for (const [from, to] of MONEY_PAIRS) {
    const low = value[from]
    const high = value[to]
    if (low !== null && high !== null && low > high) {
      context.addIssue({ code: 'custom', path: [to], message: 'The “to” amount can’t be lower than the “from” amount.' })
    }
  }
})
export type ListingContent = z.infer<typeof listingDraftSchema>

/** What must be filled in before Sea N Shore reviews a listing. Checked again on the stored version. */
export function missingForReview(content: ListingContent): PlainFieldErrors {
  const errors: PlainFieldErrors = {}
  const need = (key: keyof ListingContent | 'registrationKind', message: string) => { errors[key] = [message] }
  if (!content.title) need('title', 'Write a title.')
  if (!content.summary) need('summary', 'Write a short summary.')
  if (!content.sector) need('sector', 'Choose a sector.')
  if (!content.regions.length) need('regions', 'Add at least one city or region.')
  if (!content.contactProfileId) need('contactProfileId', 'Choose the founder or contact person.')
  if (!content.trackRecord) need('trackRecord', 'Describe your track record.')
  if (!content.partnerGets) need('partnerGets', 'Say what the partner gets.')
  if (!content.earningsModel) need('earningsModel', 'Describe the earnings model.')
  if (!content.launchSteps) need('launchSteps', 'List the steps from the first call to launch.')
  if (!hasRegistration(content)) {
    if (content.registrationType) need('registrationNumber', REGISTRATION_ERRORS.numberMissing)
    else if (content.registrationNumber) need('registrationType', REGISTRATION_ERRORS.typeMissing)
    else need('registrationKind', REGISTRATION_ERRORS.missing)
  }
  if (!content.notAnOfferConfirmed) need('notAnOfferConfirmed', 'Tick the box to confirm.')
  return errors
}

/** The text a listing publishes, for the safety filter and the reviewer's warnings. */
export function listingTexts(content: ListingContent): string[] {
  return [content.title, content.summary, content.regions.join(', '), content.trackRecord, content.partnerGets, content.moneyNote, content.earningsModel, content.launchSteps]
}

function string(formData: FormData, name: string) {
  const value = formData.get(name)
  return typeof value === 'string' ? value : ''
}

/** The listing form's fields, as typed (kept to show again when something is wrong). */
export function readListingForm(formData: FormData) {
  return {
    opportunityType: string(formData, 'opportunityType'),
    title: string(formData, 'title'),
    summary: string(formData, 'summary'),
    sector: string(formData, 'sector'),
    regions: readRegions(string(formData, 'regions')),
    contactProfileId: string(formData, 'contactProfileId') || null,
    trackRecord: string(formData, 'trackRecord'),
    partnerGets: string(formData, 'partnerGets'),
    joiningFeeFrom: string(formData, 'joiningFeeFrom'),
    joiningFeeTo: string(formData, 'joiningFeeTo'),
    setupCostFrom: string(formData, 'setupCostFrom'),
    setupCostTo: string(formData, 'setupCostTo'),
    yearlyCostFrom: string(formData, 'yearlyCostFrom'),
    yearlyCostTo: string(formData, 'yearlyCostTo'),
    moneyNote: string(formData, 'moneyNote'),
    earningsModel: string(formData, 'earningsModel'),
    launchSteps: string(formData, 'launchSteps'),
    cin: string(formData, 'cin') || null,
    llpin: string(formData, 'llpin') || null,
    gstin: string(formData, 'gstin') || null,
    registrationType: string(formData, 'registrationType') || null,
    registrationNumber: string(formData, 'registrationNumber') || null,
    notAnOfferConfirmed: formData.get('notAnOfferConfirmed') === 'on',
  }
}

export function parseListing(input: unknown): { ok: true; content: ListingContent } | { ok: false; fieldErrors: PlainFieldErrors } {
  const parsed = listingDraftSchema.safeParse(input)
  return parsed.success ? { ok: true, content: parsed.data } : { ok: false, fieldErrors: plainFieldErrors(parsed.error, FIELD_LABELS) }
}

export const interestSchema = z.object({
  opportunityId: z.uuid(),
  note: z.string().trim().max(LIMITS.interestNote, { error: `Your note can have at most ${LIMITS.interestNote} characters.` }).transform((value) => value || null),
  noticeAccepted: z.literal(true),
  /** The wording the member had on screen. An older one is refused, so what is saved is what they read. */
  noticeVersion: z.literal(OPPORTUNITY_NOTICE_VERSION),
})

export const reportSchema = z.object({
  opportunityId: z.uuid(),
  reason: z.enum(REPORT_REASONS),
  details: z.string().trim().max(LIMITS.reportDetails).transform((value) => value || null),
})

export const reasonSchema = z.string().trim().min(1).max(LIMITS.reason)
