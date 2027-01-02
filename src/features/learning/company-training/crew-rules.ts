import { z } from 'zod'
import { PRIVATE_TRAINING_CONSENT_VERSION, type CompanyTrainingConsentVersion } from './private-training-rules'

/**
 * Company training crew (round D, part 3): who a company may give seats to. Only Sea N Shore members who accepted the
 * company's invitation. Accepting is the member's consent to share, for the courses the company assigns them, their
 * progress and the certificate for that course, and nothing else. Safe to import from client components.
 */

/**
 * The consent a member gives a company. v1 (round D) covers seat courses only. v2 (private training, owner, 29 Dec 2026)
 * adds the company's own staff courses, which of them it requires, their due dates and the best quiz score. Which one an
 * invitation shows and records depends on the organization (consentVersionFor): v2 only while its private training is
 * open. Staff who accepted v1 keep sharing seat courses; they accept v2 once before they first open a staff-only course.
 */
export const INVITATION_DAYS = 30
export const INVITE_BATCH_MAX = 50
export const INVITES_PER_DAY = 300

export type ConsentWording = { shares: string[]; neverShares: string[]; summary: string }

/** The wording of one consent version. v1 is word for word what members were shown before private training. */
export function consentWording(companyName: string, version: CompanyTrainingConsentVersion): ConsentWording {
  if (version !== PRIVATE_TRAINING_CONSENT_VERSION) {
    return {
      shares: [
        `The courses ${companyName} assigns you with a seat`,
        'Your progress and completion in those courses',
        'The certificate for each of those courses (number, issue date and expiry)',
      ],
      neverShares: [
        'Your other courses, purchases and certificates',
        'Your quiz answers, messages, posts and the rest of your profile',
      ],
      summary: `${companyName} will see your progress and certificates for the courses it assigns you, and nothing else. You can stop sharing at any time from My Learning.`,
    }
  }
  return {
    shares: [
      `The courses ${companyName} assigns you with a seat`,
      `The training courses ${companyName} publishes for its own staff, which ones it requires you to do, and their due dates`,
      'Your progress, completion and best quiz score in those courses',
      'The certificate for each of those courses (number, issue date and expiry)',
      `The rank and vessel ${companyName} records for you`,
      `Trainers from ${companyName} who run your class can see your progress in that class`,
    ],
    neverShares: [
      'Your other courses, purchases and certificates',
      'Your quiz answers, messages, posts and the rest of your profile',
    ],
    summary: `${companyName} will see your progress, quiz scores and certificates for its courses, and nothing else. You can stop sharing at any time from My Learning. Reports ${companyName} has already downloaded stay with it. Your certificates stay yours.`,
  }
}

/** Shown before a member stops sharing (owner, 29 Dec 2026). */
export function stopSharingWording(companyName: string) {
  return `Stop sharing with ${companyName}? ${companyName} will see "Not sharing" instead of your progress. You can still open its courses unless it removes you from its staff list. Your progress is kept, and your certificates stay on your profile.`
}

const tag = z.string().trim().max(80).transform((value) => value.replace(/\s+/g, ' ')).transform((value) => value || null)

export const crewTagsSchema = z.object({ vessel: tag.nullable().optional(), rank: tag.nullable().optional() })

/** Splits pasted text into unique, lower-case email addresses; anything that is not an address is returned apart. */
export function parseInviteEmails(text: string) {
  const valid: string[] = []
  const invalid: string[] = []
  for (const raw of text.split(/[\s,;]+/)) {
    const email = raw.trim().replace(/^<|>$/g, '').toLowerCase()
    if (!email) continue
    if (email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      if (!valid.includes(email)) valid.push(email)
    } else if (!invalid.includes(email)) invalid.push(email)
  }
  return { valid, invalid }
}

export type CrewRefusal =
  | 'invite_none'
  | 'invite_too_many'
  | 'invite_daily_limit'
  | 'invite_staff_limit'
  | 'invitation_not_found'
  | 'invitation_other_email'
  | 'invitation_closed'
  | 'consent_changed'
  | 'crew_member_not_found'

export class CrewError extends Error {
  /** For the limit refusals: the organization's own limit, so the message names it. */
  constructor(readonly code: CrewRefusal, readonly limit?: number) {
    super(code)
    this.name = 'CrewError'
  }
}

/** Staff limit refusal (private training, part 3b), shared by the paste box and the CSV import. */
export function staffLimitMessage(limit: number) {
  return `Your staff limit is ${limit}. Remove people or ask Sea N Shore to raise it.`
}

/** Daily invitation limit refusal: 300 normally, or the organization's own limit (private training, part 3b). */
export function dailyInviteLimitMessage(limit: number) {
  return `Your organization can send ${limit} invitations in 24 hours, and that would go over it. Invite fewer people, or try again tomorrow.`
}

export function crewRefusalMessage(code: CrewRefusal, limit?: number) {
  switch (code) {
    case 'invite_none':
      return 'Enter at least one email address.'
    case 'invite_too_many':
      return `Invite up to ${INVITE_BATCH_MAX} people at a time.`
    case 'invite_daily_limit':
      return dailyInviteLimitMessage(limit ?? INVITES_PER_DAY)
    case 'invite_staff_limit':
      return limit ? staffLimitMessage(limit) : 'Your staff limit is reached. Remove people or ask Sea N Shore to raise it.'
    case 'invitation_not_found':
      return 'We could not find this invitation. It may have been cancelled.'
    case 'invitation_other_email':
      return 'This invitation was sent to a different email address. Sign in with the account for that address to answer it.'
    case 'invitation_closed':
      return 'This invitation is no longer open. Ask the organization to invite you again.'
    case 'consent_changed':
      return 'The sharing terms for this invitation changed while you were reading them. Please read the updated terms and accept again.'
    case 'crew_member_not_found':
      return 'We could not find this crew member. Refresh the page and try again.'
  }
}
