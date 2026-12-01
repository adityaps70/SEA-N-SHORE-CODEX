import { DISPOSABLE_EMAIL_DOMAINS, emailDomain } from '@/lib/auth/disposable-email'

/**
 * Sign-up protection (owner, 1 Dec). Pure rules, safe on client and server; the lists come from Admin › Settings
 * (site_settings key `signup_protection`) with the defaults below.
 *
 * 1. Email aliases and throwaway inboxes are refused at sign-up and at an email change. Apple's
 *    privaterelay.appleid.com is never refused, whatever the list says: the iPhone app will offer Sign in with Apple.
 * 2. Names and usernames containing a reserved word are refused. Whole words only: "Testa" or "Adminson" pass, while
 *    "QA Team", "Sea N Shore Official" and "sea-n-shore" do not.
 */

/** Alias and forwarding services (owner's list and similar), on top of the throwaway inboxes already refused. */
export const ALIAS_EMAIL_DOMAINS: readonly string[] = Object.freeze([
  '33mail.com', 'addy.io', 'aleeas.com', 'anonaddy.com', 'anonaddy.me', 'duck.com', 'mozmail.com', 'passinbox.com',
  'passmail.com', 'passmail.net', 'relay.firefox.com', 'simplelogin.com', 'simplelogin.fr', 'slmail.me',
])

/** Never refused, even if an administrator adds it: Sign in with Apple's private relay. */
export const NEVER_BLOCKED_EMAIL_DOMAINS: readonly string[] = Object.freeze(['privaterelay.appleid.com'])

export const DEFAULT_BLOCKED_EMAIL_DOMAINS: readonly string[] = Object.freeze(
  [...new Set([...DISPOSABLE_EMAIL_DOMAINS, ...ALIAS_EMAIL_DOMAINS])].sort(),
)

export const DEFAULT_RESERVED_WORDS: readonly string[] = Object.freeze([
  'qa', 'test', 'tester', 'admin', 'staff', 'support', 'moderator', 'seanshore', 'sea n shore', 'official',
])

export const BLOCKED_EMAIL_MESSAGE = 'Please sign up with your regular email address.'
export const RESERVED_NAME_MESSAGE = 'This name isn’t allowed.'
export const RESERVED_USERNAME_MESSAGE = 'This username isn’t allowed.'

/** A domain as admins type it: lower case, no "@", no trailing dot. Null when it is not a plausible domain. */
export function normaliseEmailDomain(value: string): string | null {
  const domain = value.trim().toLowerCase().replace(/^@+/, '').replace(/\.+$/, '')
  return /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain) ? domain : null
}

function suffixes(domain: string) {
  const labels = domain.split('.')
  return labels.slice(0, -1).map((_, index) => labels.slice(index).join('.'))
}

/** True when the address's domain, or a domain it is a subdomain of, is on the list (never Apple's relay). */
export function isBlockedEmail(email: unknown, blockedDomains: readonly string[]): boolean {
  const domain = emailDomain(email)
  if (!domain) return false
  const own = suffixes(domain)
  if (own.some((suffix) => NEVER_BLOCKED_EMAIL_DOMAINS.includes(suffix))) return false
  const blocked = new Set(blockedDomains)
  return own.some((suffix) => blocked.has(suffix))
}

/** Words of a name or username: lower case, letters and digits, split on everything else ("sea-n-shore" → sea n shore). */
export function nameWords(value: string): string[] {
  return value.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
}

/** The first reserved word (or phrase) that appears as whole words in the value, or null. */
export function reservedWordIn(value: string, reservedWords: readonly string[]): string | null {
  const words = nameWords(value)
  if (!words.length) return null
  for (const reserved of reservedWords) {
    const phrase = nameWords(reserved)
    if (!phrase.length) continue
    for (let start = 0; start + phrase.length <= words.length; start += 1) {
      if (phrase.every((word, offset) => words[start + offset] === word)) return reserved
    }
  }
  return null
}

/**
 * Our automated test accounts keep working: load-test accounts (created by AWS admin calls, never through sign-up)
 * and the CI runs' @example.com accounts, but only when the run also sent the secret test header (signup-bypass.ts).
 */
export type SignupExemption = 'none' | 'test_run'
