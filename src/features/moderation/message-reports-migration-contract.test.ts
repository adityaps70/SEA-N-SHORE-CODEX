import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GENERAL_REPORT_REASONS, MESSAGE_REPORT_REASONS, MODERATION_TARGET_TYPES, PROFILE_REPORT_REASONS } from './types'

const sql = readFileSync('infra/aws/database/migrations/0123_message_reports_terms_acceptance.sql', 'utf8')

describe('0123 message reports and terms acceptance migration', () => {
  it('allows every target type and reason the app can send', () => {
    for (const targetType of MODERATION_TARGET_TYPES) expect(sql).toContain(`'${targetType}'`)
    for (const reason of new Set([...GENERAL_REPORT_REASONS, ...PROFILE_REPORT_REASONS, ...MESSAGE_REPORT_REASONS])) {
      // Copyright complaints are stored as 'other' with a marked details text.
      if (reason === 'copyright_infringement') continue
      expect(sql).toContain(`'${reason}'`)
    }
  })

  it('creates the terms acceptance table, one row per member and version, removed with the member', () => {
    expect(sql).toMatch(/create table if not exists public\.terms_acceptances/i)
    expect(sql).toMatch(/primary key \(profile_id, terms_version\)/)
    expect(sql).toMatch(/references public\.profiles\(id\) on delete cascade/)
    expect(sql).toMatch(/source in \('web_onboarding', 'app'\)/)
  })

  it('marks app sign-ins on auth_sessions (180-day app sign-in, folded in 13 Dec)', () => {
    expect(sql).toMatch(/alter table public\.auth_sessions\s+add column if not exists app_client boolean not null default false;/)
  })

  it('keeps Sign in with Apple’s link and encrypted refresh token (folded in 14 Dec), found by Apple or Cognito user', () => {
    expect(sql).toMatch(/create table if not exists public\.apple_sign_ins \(\s+apple_subject text primary key,\s+cognito_username text not null,\s+refresh_token_ciphertext text not null,/)
    expect(sql).toMatch(/create index if not exists apple_sign_ins_cognito_username_idx\s+on public\.apple_sign_ins \(cognito_username\);/)
    expect(sql).not.toMatch(/apple_sign_ins[^;]*refresh_token text/)
  })

  it('is safe to run twice and never drops data', () => {
    expect(sql).not.toMatch(/drop table|drop column|truncate|delete from/i)
    for (const statement of sql.match(/add constraint[^;]+;/gi) ?? []) {
      expect(sql.slice(0, sql.indexOf(statement))).toMatch(/drop constraint if exists/i)
    }
  })
})
