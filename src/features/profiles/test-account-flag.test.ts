import { describe, expect, it, vi } from 'vitest'
import {
  countedProfileSql,
  createTestAccountFlagProbe,
  discoverableProfileAnySchemaSql,
  discoverableProfileSql,
  isTestAccountProfileSql,
  TEST_ACCOUNT_FLAG_RECHECK_MS,
} from './test-account-flag'

/** Test / tutorial accounts (migration 0125): one discovery condition, and the safety net before the migration. */
describe('discoverableProfileSql', () => {
  it('leaves test / tutorial accounts out once 0125 is applied, and hides nobody before it', () => {
    expect(discoverableProfileSql('p', true)).toBe('not p.is_test_account')
    expect(discoverableProfileSql('cp', true)).toBe('not cp.is_test_account')
    expect(discoverableProfileSql('p', false)).toBe('true')
  })

  it('accepts only a plain SQL alias', () => {
    expect(() => discoverableProfileSql('p; drop table x', true)).toThrow('test_account_alias_invalid')
    expect(() => discoverableProfileSql('P', true)).toThrow('test_account_alias_invalid')
  })
})

describe('isTestAccountProfileSql', () => {
  it('looks the id up once 0125 is applied, and is plain false before it', () => {
    expect(isTestAccountProfileSql('$3::uuid', true)).toBe(
      'exists (select 1 from public.profiles test_account_profile where test_account_profile.id = $3::uuid and test_account_profile.is_test_account)',
    )
    expect(isTestAccountProfileSql('t.actor', true)).toContain('test_account_profile.id = t.actor and')
    expect(isTestAccountProfileSql('$3::uuid', false)).toBe('false')
  })

  it('accepts only a parameter or a qualified column', () => {
    for (const bad of ['actor', '$x', "'x' or true", 't.actor; drop table x']) {
      expect(() => isTestAccountProfileSql(bad, true), bad).toThrow('test_account_profile_id_invalid')
    }
  })
})

describe('the any-schema form (admin filters report)', () => {
  it('reads the flag from the row, so a database without the column counts everyone', () => {
    expect(discoverableProfileAnySchemaSql('p')).toBe("not coalesce((to_jsonb(p) ->> 'is_test_account')::boolean, false)")
    expect(() => discoverableProfileAnySchemaSql('p.x')).toThrow('test_account_alias_invalid')
    expect(countedProfileSql('p', 'any_schema')).toBe(discoverableProfileAnySchemaSql('p'))
    expect(countedProfileSql('p', true)).toBe('not p.is_test_account')
    expect(countedProfileSql('p', false)).toBe('true')
  })
})

describe('createTestAccountFlagProbe', () => {
  it('remembers the column for good once it is found', async () => {
    const query = vi.fn().mockResolvedValue([{ present: true }])
    const probe = createTestAccountFlagProbe({ query })
    expect(await probe.ready()).toBe(true)
    expect(await probe.ready()).toBe(true)
    expect(query).toHaveBeenCalledTimes(1)
    expect(query.mock.calls[0]![0]).toContain("table_name = 'profiles' and column_name = 'is_test_account'")
  })

  it('checks again a minute after finding it missing', async () => {
    let at = 1_000
    const query = vi.fn().mockResolvedValueOnce([{ present: false }]).mockResolvedValueOnce([{ present: true }])
    const probe = createTestAccountFlagProbe({ query, now: () => at })
    expect(await probe.ready()).toBe(false)
    at += TEST_ACCOUNT_FLAG_RECHECK_MS - 1
    expect(await probe.ready()).toBe(false)
    expect(query).toHaveBeenCalledTimes(1)
    at += 1
    expect(await probe.ready()).toBe(true)
    expect(query).toHaveBeenCalledTimes(2)
  })

  it('treats a failed check as present for a minute (the statement that follows reports its own error)', async () => {
    let at = 0
    const query = vi.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce([{ present: false }])
    const probe = createTestAccountFlagProbe({ query, now: () => at })
    expect(await probe.ready()).toBe(true)
    expect(await probe.ready()).toBe(true)
    expect(query).toHaveBeenCalledTimes(1)
    at += TEST_ACCOUNT_FLAG_RECHECK_MS
    expect(await probe.ready()).toBe(false)
  })

  it('shares one check between concurrent callers', async () => {
    let release: (rows: unknown[]) => void = () => undefined
    const query = vi.fn(() => new Promise<never[]>((resolve) => { release = resolve as never }))
    const probe = createTestAccountFlagProbe({ query: query as never })
    const both = Promise.all([probe.ready(), probe.ready()])
    release([{ present: true }])
    expect(await both).toEqual([true, true])
    expect(query).toHaveBeenCalledTimes(1)
  })
})
