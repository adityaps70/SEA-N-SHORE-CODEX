import { DEFAULT_RESERVED_WORDS, RESERVED_NAME_MESSAGE, RESERVED_USERNAME_MESSAGE, reservedWordIn } from '../signup-rules'

/**
 * Test stand-in for name-rules-server.ts: the same checks with the default reserved words and no database or
 * request headers. `vi.mock('@/features/auth/name-rules-server', () => import('@/features/auth/testing/name-rules-default'))`.
 */
export async function isTestRunAccount() {
  return false
}

export async function reservedWords() {
  return DEFAULT_RESERVED_WORDS
}

export async function reservedNameFieldErrors(input: { fullName?: string | null; slug?: string | null; email: string | null }) {
  const errors: Record<string, string[]> = {}
  if (input.fullName && reservedWordIn(input.fullName, DEFAULT_RESERVED_WORDS)) errors.fullName = [RESERVED_NAME_MESSAGE]
  if (input.slug && reservedWordIn(input.slug, DEFAULT_RESERVED_WORDS)) errors.slug = [RESERVED_USERNAME_MESSAGE]
  return Object.keys(errors).length ? errors : null
}
