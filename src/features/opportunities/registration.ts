import { FIELD_LABELS } from './wording'

/** The registrations a business can choose from: one is enough. "other" is a type and a number of its own. */
export const REGISTRATION_KINDS = ['cin', 'llpin', 'gstin', 'other'] as const
export type RegistrationKind = (typeof REGISTRATION_KINDS)[number]
/** What can be stored while migration 0131 has not run. */
export const FIRST_REGISTRATION_KINDS = ['cin', 'gstin'] as const satisfies readonly RegistrationKind[]

export type Registration = { cin: string | null; llpin: string | null; gstin: string | null; registrationType: string | null; registrationNumber: string | null }

/** The one the form opens with. */
export function registrationKind(value: Registration): RegistrationKind {
  if (value.cin) return 'cin'
  if (value.llpin) return 'llpin'
  if (value.gstin) return 'gstin'
  return value.registrationType || value.registrationNumber ? 'other' : 'cin'
}

export const hasRegistration = (value: Registration) => Boolean(value.cin || value.llpin || value.gstin || (value.registrationType && value.registrationNumber))

/** What was given, to read: [name, number]. A listing from before the choice can have two. */
export function registrationLines(value: Registration): Array<[label: string, number: string]> {
  const other = value.registrationType || value.registrationNumber
  return [
    ...(value.cin ? [[FIELD_LABELS.cin, value.cin] as [string, string]] : []),
    ...(value.llpin ? [[FIELD_LABELS.llpin, value.llpin] as [string, string]] : []),
    ...(value.gstin ? [[FIELD_LABELS.gstin, value.gstin] as [string, string]] : []),
    ...(other ? [[value.registrationType ?? 'Other registration', value.registrationNumber ?? 'Not given'] as [string, string]] : []),
  ]
}

/** Small separators people type inside a number. "/" stays: it splits parts, as in 123/2020. */
const joined = (value: string) => value.normalize('NFKC').toUpperCase().replace(/[\s.\-\u2010-\u2015]/g, '')
/** Twelve digits that start with 2 to 9 (or the 16 digits of a virtual ID), also written 4/4/4. */
const AADHAAR_NUMBER = /(?<!\d)[2-9]\d{3}(\/?)\d{4}\1\d{4}(?:\1\d{4})?(?!\d)/
/** AAAPA0000A: the fourth letter says who holds it (P is a person). None of them is a registration. */
const PAN_NUMBER = /[A-Z]{3}[ABCFGHJLPT][A-Z]\/?\d{4}\/?[A-Z](?![A-Z0-9])/
const IDENTITY_WORDS = /\b(?:a+dh+a+r\w*|uidai|pan|pan ?card|permanent account|passport|voter)\b/i

/**
 * A person's identity number or paper in place of a registration: Aadhaar, or any PAN (a company's PAN is no
 * registration either). Reads the type and the number. The database refuses the same numbers (migration 0131).
 */
export function looksLikeIdentityNumber(value: string): boolean {
  const text = joined(value)
  return AADHAAR_NUMBER.test(text) || PAN_NUMBER.test(text)
}
export function namesIdentityPaper(value: string): boolean {
  return IDENTITY_WORDS.test(value.normalize('NFKC').replace(/\./g, '').replace(/[_-]+/g, ' '))
}
