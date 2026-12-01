import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createLinkedAccountsRepository, linkedGroupLabel } from './linked-accounts'
import { createSignupReviewRepository, loadSignupReview } from './signup-review'
import { createSignupSpikeRepository } from './signup-spike'

/**
 * Sign-up protection rules 5, 6 and 8 against the real schema (PGlite, every migration): the possibly linked accounts
 * grouping (first sign-in's ip_hash, the window, two or more), the spike count and the sign-up review. Placeholder data only.
 */
let db: TestDatabase
let admin: string
const NOW = new Date('2026-12-01T12:00:00.000Z')
const NETWORK_A = 'a'.repeat(32)
const NETWORK_B = 'b'.repeat(32)
const NETWORK_C = 'c'.repeat(32)

const query = (text: string, values?: readonly unknown[]) => db.query(text, values)

function hoursAgo(hours: number) {
  return new Date(NOW.getTime() - hours * 60 * 60 * 1000).toISOString()
}

async function account(input: {
  name: string
  createdHoursAgo: number
  sessions?: Array<{ ipHash: string | null; hoursAgo: number }>
  loadTest?: boolean
  email?: string
  status?: string
}) {
  const rows = await db.query(
    `insert into public.profiles (id, full_name, slug, created_at, is_load_test, account_status)
     values (gen_random_uuid(), $1, $2, $3, $4, $5::public.account_status) returning id`,
    [input.name, input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), hoursAgo(input.createdHoursAgo), input.loadTest ?? false, input.status ?? 'active'],
  )
  const id = String(rows[0]!.id)
  for (const session of input.sessions ?? []) {
    await db.query(
      `insert into public.auth_sessions (profile_id, token_origin_hash, created_at, last_seen_at, ip_hash) values ($1, $2, $3, $3, $4)`,
      [id, randomBytes(32).toString('hex'), hoursAgo(session.hoursAgo), session.ipHash],
    )
  }
  if (input.email) {
    await db.query(
      `insert into public.identity_accounts (profile_id, provider, provider_subject, email) values ($1, 'cognito', $2, $3)`,
      [id, `placeholder-${id}`, input.email],
    )
  }
  return id
}

beforeAll(async () => {
  db = await createTestDatabase()
  // Test-only, as in the other admin tests: placeholder profiles without every identity field.
  await db.query(`alter table public.profiles drop constraint if exists profiles_completed_identity_check`)
  admin = await account({ name: 'Placeholder Admin', createdHoursAgo: 24 * 400 })
  await db.query(`insert into public.user_roles (user_id, role) values ($1, 'administrator')`, [admin])
}, 120_000)

afterAll(async () => {
  await db?.close()
})

describe('possibly linked accounts (rule 6)', () => {
  it('groups accounts whose first sign-in shares a network and that were created within the window', async () => {
    // Network A: three accounts within 6 hours, then one 20 hours later (outside the window).
    const a1 = await account({ name: 'Placeholder A One', createdHoursAgo: 30, sessions: [{ ipHash: NETWORK_A, hoursAgo: 30 }] })
    const a2 = await account({ name: 'Placeholder A Two', createdHoursAgo: 28, sessions: [{ ipHash: NETWORK_A, hoursAgo: 28 }] })
    const a3 = await account({ name: 'Placeholder A Three', createdHoursAgo: 25, sessions: [{ ipHash: NETWORK_A, hoursAgo: 25 }, { ipHash: NETWORK_B, hoursAgo: 2 }] })
    const aLate = await account({ name: 'Placeholder A Late', createdHoursAgo: 5, sessions: [{ ipHash: NETWORK_A, hoursAgo: 5 }] })
    // Network B: one account first, plus an account whose LATER sign-in is from B (not linked: first sign-in is C).
    const b1 = await account({ name: 'Placeholder B One', createdHoursAgo: 3, sessions: [{ ipHash: NETWORK_B, hoursAgo: 3 }] })
    await account({ name: 'Placeholder C One', createdHoursAgo: 2, sessions: [{ ipHash: NETWORK_C, hoursAgo: 2 }, { ipHash: NETWORK_B, hoursAgo: 1 }] })
    // Network C again, but a load-test account and one older than 30 days: neither counts.
    await account({ name: 'Placeholder Load Test', createdHoursAgo: 2, loadTest: true, sessions: [{ ipHash: NETWORK_C, hoursAgo: 2 }] })
    await account({ name: 'Placeholder Old', createdHoursAgo: 24 * 31, sessions: [{ ipHash: NETWORK_C, hoursAgo: 24 * 31 }] })
    // A first sign-in with no hash links nobody.
    await account({ name: 'Placeholder No Hash', createdHoursAgo: 3, sessions: [{ ipHash: null, hoursAgo: 3 }, { ipHash: NETWORK_B, hoursAgo: 1 }] })

    const repository = createLinkedAccountsRepository({ query })
    const groups = await repository.listGroups(admin, { windowHours: 6, now: NOW })

    expect(groups).toHaveLength(1)
    expect(groups[0]).toMatchObject({ label: linkedGroupLabel(NETWORK_A), size: 3 })
    expect(groups[0]!.accounts.map((entry) => entry.id)).toEqual([a1, a2, a3])
    expect(groups[0]!.accounts[0]).toMatchObject({ fullName: 'Placeholder A One', slug: 'placeholder-a-one', status: 'active', isAdministrator: false })
    expect(groups.flatMap((group) => group.accounts.map((entry) => entry.id))).not.toContain(aLate)
    expect(groups.flatMap((group) => group.accounts.map((entry) => entry.id))).not.toContain(b1)

    // A wider window takes in the late account; groups are still two or more accounts.
    const wide = await repository.listGroups(admin, { windowHours: 48, now: NOW })
    expect(wide).toHaveLength(1)
    expect(wide[0]!.accounts.map((entry) => entry.id)).toEqual([a1, a2, a3, aLate])

    // A second account first seen on network B makes a new group, listed first (newest).
    const b2 = await account({ name: 'Placeholder B Two', createdHoursAgo: 1, sessions: [{ ipHash: NETWORK_B, hoursAgo: 1 }] })
    const withB = await repository.listGroups(admin, { windowHours: 6, now: NOW })
    expect(withB.map((group) => group.label)).toEqual([linkedGroupLabel(NETWORK_B), linkedGroupLabel(NETWORK_A)])
    expect(withB[0]!.accounts.map((entry) => entry.id)).toEqual([b1, b2])

    // Never an IP hash (or anything shaped like one) in what the page receives.
    const serialized = JSON.stringify(withB)
    for (const hash of [NETWORK_A, NETWORK_B, NETWORK_C]) expect(serialized).not.toContain(hash)
    expect(serialized).not.toMatch(/[0-9a-f]{32}/)
    expect(withB[0]!.label).toMatch(/^[0-9a-f]{6}$/)
  })

  it('is for platform administrators only', async () => {
    const member = await account({ name: 'Placeholder Member', createdHoursAgo: 100 })
    await expect(createLinkedAccountsRepository({ query }).listGroups(member, { windowHours: 6, now: NOW })).rejects.toThrow('admin_forbidden')
  })
})

describe('sign-up spike count (rule 5)', () => {
  it('counts accounts from the last hour without load-test and @example.com test accounts, and remembers an alert', async () => {
    const repository = createSignupSpikeRepository({ query, loadThreshold: async () => 50 })
    const before = await repository.countRecentSignups(60)
    await db.query(`insert into public.profiles (id, full_name) values (gen_random_uuid(), 'Placeholder Fresh One'), (gen_random_uuid(), 'Placeholder Fresh Two')`)
    await db.query(`insert into public.profiles (id, full_name, is_load_test) values (gen_random_uuid(), 'Placeholder Load', true)`)
    const ci = await db.query(`insert into public.profiles (id, full_name) values (gen_random_uuid(), 'Placeholder CI') returning id`)
    await db.query(
      `insert into public.identity_accounts (profile_id, provider, provider_subject, email) values ($1, 'cognito', 'placeholder-ci', 'ci-run@example.com')`,
      [ci[0]!.id],
    )
    await db.query(`insert into public.profiles (id, full_name, created_at) values (gen_random_uuid(), 'Placeholder Earlier', now() - interval '2 hours')`)
    expect(await repository.countRecentSignups(60) - before).toBe(2)

    expect(await repository.alertedWithin(6)).toBe(false)
    await repository.recordAlert({ count: 80, threshold: 50, windowMinutes: 60 })
    expect(await repository.alertedWithin(6)).toBe(true)
    const [row] = await db.query(`select actor_id, target_type, metadata from public.audit_events where action = 'signup.spike_alerted'`)
    expect(row).toMatchObject({ actor_id: null, target_type: 'signup_spike', metadata: { count: 80, threshold: 50, windowMinutes: 60 } })
    await db.query(`update public.audit_events set created_at = now() - interval '7 hours' where action = 'signup.spike_alerted'`)
    expect(await repository.alertedWithin(6)).toBe(false)
  })

  it('reads the threshold, falling back to 50 when the setting cannot be read', async () => {
    expect(await createSignupSpikeRepository({ query, loadThreshold: async () => { throw new Error('unavailable') } }).threshold()).toBe(50)
  })
})

describe('sign-up review (rule 8)', () => {
  it('reads every sign-in email of each account, without load-test accounts or deleted records', async () => {
    const flagged = await account({ name: 'Placeholder Relay Seller', createdHoursAgo: 1, email: 'seller@duck.com' })
    const apple = await account({ name: 'Placeholder Apple', createdHoursAgo: 1, email: 'abc@privaterelay.appleid.com' })
    await account({ name: 'Placeholder Load Duck', createdHoursAgo: 1, email: 'load@duck.com', loadTest: true })
    await account({ name: 'Placeholder Deleted Duck', createdHoursAgo: 1, email: 'gone@duck.com', status: 'deletion_requested' })
    const repository = createSignupReviewRepository({ query })
    const { candidates, truncated } = await repository.listCandidates(admin)
    expect(truncated).toBe(false)
    expect(candidates.find((entry) => entry.id === flagged)?.emails).toEqual(['seller@duck.com'])
    expect(candidates.map((entry) => entry.fullName)).not.toContain('Placeholder Load Duck')
    expect(candidates.map((entry) => entry.fullName)).not.toContain('Placeholder Deleted Duck')

    const result = await loadSignupReview(admin, { blockedEmailDomains: ['duck.com', 'privaterelay.appleid.com'], reservedWords: ['admin'] }, repository)
    expect(result.blockedEmail.map((entry) => entry.id)).toEqual([flagged])
    expect(result.blockedEmail.map((entry) => entry.id)).not.toContain(apple)
    expect(result.reservedName).toEqual([expect.objectContaining({ id: admin, word: 'admin', isAdministrator: true })])
    expect(JSON.stringify(result)).not.toContain('@')
    await expect(repository.listCandidates(flagged)).rejects.toThrow('admin_forbidden')
  })
})
