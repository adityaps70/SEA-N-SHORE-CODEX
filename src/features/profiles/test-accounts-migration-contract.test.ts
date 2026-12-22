import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const sql = readFileSync('infra/aws/database/migrations/0125_test_accounts.sql', 'utf8')
const statements = sql.split('-- statement-breakpoint')
  .map((part) => part.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n').trim())
  .filter(Boolean)

describe('0125 test / tutorial accounts migration', () => {
  it('adds one boolean flag on profiles, off for every existing account', () => {
    expect(statements).toEqual(['alter table public.profiles add column if not exists is_test_account boolean not null default false;'])
  })

  it('names the column the app reads', () => {
    const helper = readFileSync('src/features/profiles/test-account-flag.ts', 'utf8')
    expect(helper).toContain("column_name = 'is_test_account'")
    expect(helper).toContain('.is_test_account`')
  })

  it('is safe to run twice, rewrites no row and is plain ASCII for the Data API', () => {
    expect(statements.join('\n')).not.toMatch(/drop |truncate|delete from|update public\./i)
    expect(statements.join('\n')).toMatch(/if not exists/)
    expect(sql).not.toMatch(/[^\x00-\x7f]/)
  })
})
