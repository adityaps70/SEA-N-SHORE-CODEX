import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { takeAppleSignIns } from '@/features/account-deletion/repository'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createAppleSignInRepository } from './repository'
import { openAppleToken, sealAppleToken } from './token-vault'

/**
 * Sign in with Apple's table (migration 0123, statements 6 and 7; 0127, its app): real SQL on PGlite with every migration.
 */
let db: TestDatabase
const query = (text: string, values?: readonly unknown[]) => db.query(text, values ? [...values] : undefined) as Promise<Array<Record<string, unknown>>>

beforeAll(async () => {
  db = await createTestDatabase()
}, 120_000)

afterAll(async () => {
  await db?.close()
})

describe('apple_sign_ins (migrations 0123 and 0127)', () => {
  it('records an Apple user’s Cognito user and keeps only the newest, encrypted refresh token', async () => {
    const repository = createAppleSignInRepository({ query })
    const key = randomBytes(32)
    await expect(repository.ready()).resolves.toBe(true)
    await expect(repository.findUsername('001234.abc.1234')).resolves.toBeNull()

    await repository.save({ subject: '001234.abc.1234', username: 'cognito-user-1', clientId: 'net.seanshore.app', refreshTokenCiphertext: sealAppleToken(key, 'first') })
    await repository.save({ subject: '001234.abc.1234', username: 'cognito-user-1', clientId: 'net.seanshore.app.preview', refreshTokenCiphertext: sealAppleToken(key, 'second') })

    await expect(repository.findUsername('001234.abc.1234')).resolves.toBe('cognito-user-1')
    const rows = await db.query(`select refresh_token_ciphertext, apple_client_id from public.apple_sign_ins where cognito_username = $1`, ['cognito-user-1'])
    expect(rows).toHaveLength(1)
    expect(openAppleToken(key, String(rows[0]!.refresh_token_ciphertext))).toBe('second')
    // 0127: the newest sign-in's app replaces the old one, so the revocation names the right bundle id.
    expect(rows[0]!.apple_client_id).toBe('net.seanshore.app.preview')
  })

  it('defaults a row to the store app and refuses any other bundle id (migration 0127)', async () => {
    await db.query(`insert into public.apple_sign_ins (apple_subject, cognito_username, refresh_token_ciphertext) values ('s-0127', 'u-0127', 'v1.x')`)
    const rows = await db.query(`select apple_client_id from public.apple_sign_ins where apple_subject = 's-0127'`)
    expect(rows[0]!.apple_client_id).toBe('net.seanshore.app')
    await expect(db.query(`update public.apple_sign_ins set apple_client_id = 'com.example.other' where apple_subject = 's-0127'`)).rejects.toThrow()
  })

  it('gives the account deletion each token with the app it came from, and removes the rows', async () => {
    const repository = createAppleSignInRepository({ query })
    await repository.save({ subject: 'del-1', username: 'deleting-user', clientId: 'net.seanshore.app', refreshTokenCiphertext: 'v1.store' })
    await repository.save({ subject: 'del-2', username: 'deleting-user', clientId: 'net.seanshore.app.preview', refreshTokenCiphertext: 'v1.preview' })
    await repository.save({ subject: 'keep-1', username: 'someone-else', clientId: 'net.seanshore.app', refreshTokenCiphertext: 'v1.other' })

    const taken = await takeAppleSignIns(query, ['deleting-user'])
    expect(taken.sort((a, b) => a.refreshTokenCiphertext.localeCompare(b.refreshTokenCiphertext))).toEqual([
      { refreshTokenCiphertext: 'v1.preview', clientId: 'net.seanshore.app.preview' },
      { refreshTokenCiphertext: 'v1.store', clientId: 'net.seanshore.app' },
    ])
    expect(await db.query(`select apple_subject from public.apple_sign_ins where cognito_username = 'deleting-user'`)).toHaveLength(0)
    expect(await db.query(`select apple_subject from public.apple_sign_ins where cognito_username = 'someone-else'`)).toHaveLength(1)
  })

  it('refuses an empty or oversized value', async () => {
    await expect(db.query(`insert into public.apple_sign_ins (apple_subject, cognito_username, refresh_token_ciphertext) values ('', 'u', 'v1.x')`)).rejects.toThrow()
    await expect(db.query(`insert into public.apple_sign_ins (apple_subject, cognito_username, refresh_token_ciphertext) values ('s', 'u', $1)`, ['x'.repeat(4097)])).rejects.toThrow()
  })
})

describe('apple_sign_ins before migration 0127 (a release ahead of the database)', () => {
  let before: TestDatabase
  const run = (text: string, values?: readonly unknown[]) => before.query(text, values ? [...values] : undefined) as Promise<Array<Record<string, unknown>>>

  beforeAll(async () => {
    before = await createTestDatabase({ skipMigrations: ['0127_apple_sign_in_client_id.sql'] })
  }, 120_000)

  afterAll(async () => {
    await before?.close()
  })

  it('keeps Apple sign-in off, and still lets the account deletion take the rows as the store app’s', async () => {
    await expect(createAppleSignInRepository({ query: run }).ready()).resolves.toBe(false)
    await run(`insert into public.apple_sign_ins (apple_subject, cognito_username, refresh_token_ciphertext) values ('old-1', 'old-user', 'v1.old')`)
    await expect(takeAppleSignIns(run, ['old-user'])).resolves.toEqual([{ refreshTokenCiphertext: 'v1.old', clientId: 'net.seanshore.app' }])
    expect(await run(`select 1 from public.apple_sign_ins`)).toHaveLength(0)
  })
})
