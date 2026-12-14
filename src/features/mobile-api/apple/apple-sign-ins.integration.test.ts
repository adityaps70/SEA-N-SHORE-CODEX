import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createAppleSignInRepository } from './repository'
import { openAppleToken, sealAppleToken } from './token-vault'

/**
 * Sign in with Apple's table (migration 0123, statements 6 and 7): real SQL on PGlite with every migration.
 */
let db: TestDatabase
const query = (text: string, values?: unknown[]) => db.query(text, values) as Promise<Array<Record<string, unknown>>>

beforeAll(async () => {
  db = await createTestDatabase()
}, 120_000)

afterAll(async () => {
  await db?.close()
})

describe('apple_sign_ins (migration 0123)', () => {
  it('records an Apple user’s Cognito user and keeps only the newest, encrypted refresh token', async () => {
    const repository = createAppleSignInRepository({ query })
    const key = randomBytes(32)
    await expect(repository.ready()).resolves.toBe(true)
    await expect(repository.findUsername('001234.abc.1234')).resolves.toBeNull()

    await repository.save({ subject: '001234.abc.1234', username: 'cognito-user-1', refreshTokenCiphertext: sealAppleToken(key, 'first') })
    await repository.save({ subject: '001234.abc.1234', username: 'cognito-user-1', refreshTokenCiphertext: sealAppleToken(key, 'second') })

    await expect(repository.findUsername('001234.abc.1234')).resolves.toBe('cognito-user-1')
    const rows = await db.query(`select refresh_token_ciphertext from public.apple_sign_ins where cognito_username = $1`, ['cognito-user-1'])
    expect(rows).toHaveLength(1)
    expect(openAppleToken(key, String(rows[0]!.refresh_token_ciphertext))).toBe('second')
  })

  it('refuses an empty or oversized value', async () => {
    await expect(db.query(`insert into public.apple_sign_ins (apple_subject, cognito_username, refresh_token_ciphertext) values ('', 'u', 'v1.x')`)).rejects.toThrow()
    await expect(db.query(`insert into public.apple_sign_ins (apple_subject, cognito_username, refresh_token_ciphertext) values ('s', 'u', $1)`, ['x'.repeat(4097)])).rejects.toThrow()
  })
})
