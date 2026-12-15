import type { QueryResultRow } from 'pg'
import { query as databaseQuery } from '@/lib/db/client'

/**
 * Test / tutorial accounts (migration 0125): profiles.is_test_account, set by a platform administrator in
 * Admin › Users. A flagged account signs in and uses everything as before; other members just cannot find it. Every
 * place where members discover people asks this module for one SQL condition, `discoverableProfileSql`, so the rule
 * is the same everywhere: people search, People you may know and "People similar to", the @-mention and photo-tag
 * pickers, community member lists and counts, the public profile sitemap and noindex, and member counts.
 *
 * Safety net (the same as the country columns of 0108): until 0125 is applied the column does not exist, so the
 * condition is plain `true` and nobody is hidden. Once present it is remembered for good (migrations are never rolled
 * back here). While missing it is checked again every 60 seconds, so the app picks the column up within a minute of
 * the migration. A failed check counts as present for 60 seconds; the statement that follows reports its own error.
 */
type Query = (text: string, values?: readonly unknown[]) => Promise<QueryResultRow[]>

export const TEST_ACCOUNT_FLAG_RECHECK_MS = 60_000

const PROBE_SQL = `select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'profiles' and column_name = 'is_test_account'
  ) as present`

export function createTestAccountFlagProbe(input: { query?: Query; now?: () => number } = {}) {
  const query: Query = input.query ?? ((text, values) => databaseQuery(text, values))
  const now = input.now ?? Date.now
  let present = false
  let assumedUntil = 0
  let absentUntil = 0
  let inFlight: Promise<boolean> | null = null

  async function check(): Promise<boolean> {
    try {
      const rows = await query(PROBE_SQL)
      present = rows[0]?.present === true
      if (!present) absentUntil = now() + TEST_ACCOUNT_FLAG_RECHECK_MS
      return present
    } catch {
      assumedUntil = now() + TEST_ACCOUNT_FLAG_RECHECK_MS
      return true
    }
  }

  /** True when profiles.is_test_account can be read and written. */
  async function ready(): Promise<boolean> {
    if (present) return true
    const at = now()
    if (at < assumedUntil) return true
    if (at < absentUntil) return false
    inFlight ??= check().finally(() => { inFlight = null })
    return inFlight
  }

  return { ready }
}

const defaultProbe = createTestAccountFlagProbe()

/** Whether migration 0125 is applied (profiles.is_test_account exists). */
export function testAccountFlagReady(): Promise<boolean> {
  return defaultProbe.ready()
}

const SQL_ALIAS = /^[a-z_][a-z0-9_]*$/

/**
 * SQL that is true when the profile `alias` may be discovered by other members: not a test / tutorial account.
 * `flagReady` is the answer of `testAccountFlagReady()`; before 0125 the condition is `true` (nobody is hidden).
 */
export function discoverableProfileSql(alias: string, flagReady: boolean) {
  if (!SQL_ALIAS.test(alias)) throw new Error('test_account_alias_invalid')
  return flagReady ? `not ${alias}.is_test_account` : 'true'
}

/** What the admin switch says before migration 0125. */
export const TEST_ACCOUNT_FLAG_MISSING_MESSAGE = 'The test / tutorial switch is not on yet: its database update (migration 0125) has not been applied. Nothing was changed.'

/** Thrown when an administrator sets the flag before 0125 (a write cannot fall back). */
export class TestAccountFlagMissingError extends Error {
  constructor() {
    super('test_account_flag_missing')
    this.name = 'TestAccountFlagMissingError'
  }
}
