import { headers } from 'next/headers'
import { siteSettingsRepository } from '@/features/site-settings/repository'
import { configuredSecret, isExampleEmail, isTestRunRequest, TEST_RUN_HEADER } from './signup-gate'
import { RESERVED_NAME_MESSAGE, RESERVED_USERNAME_MESSAGE, reservedWordIn } from './signup-rules'

/**
 * Sign-up protection (owner, 1 Dec), rule 2 after sign-up: a name or username entered in onboarding, the profile
 * editor or the profile header may not contain a reserved word (Admin › Settings, whole words only). Our CI test
 * accounts are exempt exactly as at sign-up: an @example.com account AND the secret test-run header.
 */
export async function isTestRunAccount(email: string | null | undefined) {
  if (!email || !isExampleEmail(email)) return false
  try {
    return isTestRunRequest((await headers()).get(TEST_RUN_HEADER), configuredSecret(process.env.SIGNUP_TEST_RUN_KEY))
  } catch {
    return false
  }
}

export async function reservedWords(): Promise<readonly string[]> {
  return (await siteSettingsRepository.get('signup_protection')).reservedWords
}

/** Field errors for a reserved word in the name or the username, or null when both are allowed (or exempt). */
export async function reservedNameFieldErrors(input: { fullName?: string | null; slug?: string | null; email: string | null }) {
  if (await isTestRunAccount(input.email)) return null
  const words = await reservedWords()
  const errors: Record<string, string[]> = {}
  if (input.fullName && reservedWordIn(input.fullName, words)) errors.fullName = [RESERVED_NAME_MESSAGE]
  if (input.slug && reservedWordIn(input.slug, words)) errors.slug = [RESERVED_USERNAME_MESSAGE]
  return Object.keys(errors).length ? errors : null
}
