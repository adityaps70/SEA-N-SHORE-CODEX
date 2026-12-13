import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createSessionGuard } from './session-guard'
import { createSessionRepository } from './session-repository'
import type { AccountQuery } from './types'

/**
 * Mobile app (owner and Architecture, 13 Dec): app sign-ins last 180 days unused and stay on the Settings › Account
 * list as long, so they can be signed out; website sign-ins stay at 30. Real SQL on PGlite with every migration.
 */
let db: TestDatabase
const query: AccountQuery = (text, values) => db.query(text, values) as Promise<Array<Record<string, unknown>>>
const APP = 'appclientid1234567890abcd'
const WEB = 'webclientid1234567890abcd'
const token = (originJti: string, clientId: string) =>
  `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ origin_jti: originJti, client_id: clientId })).toString('base64url')}.signature`
const context = () => ({ userAgentSummary: 'Sea N Shore on iPhone', city: null, country: null, ip: null })

beforeAll(async () => {
  db = await createTestDatabase()
}, 120_000)

afterAll(async () => {
  await db?.close()
})

describe('app sign-ins (migration 0124)', () => {
  it('marks app rows, keeps them for 180 days unused and lists them as long; the website stays at 30', async () => {
    const [profile] = await db.query(`insert into public.profiles (id, full_name) values (gen_random_uuid(), 'Placeholder Seafarer') returning id`)
    const profileId = String(profile!.id)
    const repository = createSessionRepository({ query })
    const guard = createSessionGuard({ repository, appClientId: () => APP, cacheTtlMs: 0 })

    const app = token('origin-app-sign-in-01', APP)
    const web = token('origin-web-sign-in-01', WEB)
    await expect(guard.check({ accessToken: app, profileId, context })).resolves.toMatchObject({ status: 'active' })
    await expect(guard.check({ accessToken: web, profileId, context })).resolves.toMatchObject({ status: 'active' })
    const flags = await db.query(`select sign_in_method, app_client from public.auth_sessions where profile_id = $1 order by app_client`, [profileId])
    expect(flags.map((row) => row.app_client)).toEqual([false, true])

    // Both last used 100 days ago: the app sign-in still works and is listed; the website's has ended.
    await db.query(`update public.auth_sessions set last_seen_at = now() - interval '100 days' where profile_id = $1`, [profileId])
    expect(await repository.listActive(profileId)).toHaveLength(1)
    const later = createSessionGuard({ repository, appClientId: () => APP, cacheTtlMs: 0 })
    await expect(later.check({ accessToken: app, profileId, context })).resolves.toMatchObject({ status: 'active' })
    await expect(later.check({ accessToken: web, profileId, context })).resolves.toMatchObject({ status: 'revoked', reason: 'idle' })

    // After 181 days the app sign-in ends and leaves the list too.
    await db.query(`update public.auth_sessions set last_seen_at = now() - interval '181 days' where profile_id = $1`, [profileId])
    expect(await repository.listActive(profileId)).toHaveLength(0)
    const latest = createSessionGuard({ repository, appClientId: () => APP, cacheTtlMs: 0 })
    await expect(latest.check({ accessToken: app, profileId, context })).resolves.toMatchObject({ status: 'revoked', reason: 'idle' })
  })
})
