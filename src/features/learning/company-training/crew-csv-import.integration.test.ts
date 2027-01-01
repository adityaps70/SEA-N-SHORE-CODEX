import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QueryResultRow } from 'pg'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'

/**
 * Company private training, part 3b, against the real schema (PGlite): the CSV preview (no writes), per-row rank and
 * vessel saved on each invitation, inserts in batches of 50, the daily invitation limit (300, or the organization's own
 * up to 500) and the staff limit, which applies only while private training is on. Placeholder data only.
 */

let db: TestDatabase
const signedIn = vi.hoisted(() => ({ id: '' }))

vi.mock('@/lib/db/client', () => ({
  query: (text: string, values?: readonly unknown[]) => db.query(text, values),
  withTransaction: <T,>(work: (client: { query: (text: string, values?: readonly unknown[]) => Promise<{ rows: QueryResultRow[] }> }) => Promise<T>) =>
    db.transaction((query) => work({ query: async (text, values) => ({ rows: await query(text, values) }) })),
}))
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: async () => ({ id: signedIn.id }) }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))

const { crewRepository, createCrewRepository } = await import('./crew-repository')
const { previewCrewCsvAction, sendCrewCsvAction } = await import('./crew-import-actions')
const { inviteCrewAction } = await import('./crew-actions')
const fixtures = await import('../learning-test-fixtures')

beforeAll(async () => {
  db = await createTestDatabase()
}, 120_000)

afterAll(async () => {
  await db?.close()
})

let sequence = 0

async function organization(privateTraining?: { enabled?: boolean; staffLimit?: number; dailyInviteLimit?: number }) {
  sequence += 1
  const admin = await fixtures.createProfile(db.query, `Placeholder Training Admin ${sequence}`)
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ($1, $2, $3, true) returning id`,
    [`placeholder-csv-org-${sequence}`, `Placeholder CSV Org ${sequence}`, admin],
  )
  const companyId = String(company!.id)
  await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'lms_manager', now())`, [companyId, admin])
  if (privateTraining) {
    await db.query(
      `insert into public.company_private_training (company_id, enabled, staff_limit, daily_invite_limit, video_hours_limit, ends_at)
       values ($1, $2, $3, $4, 25, now() + interval '1 year')`,
      [companyId, privateTraining.enabled ?? true, privateTraining.staffLimit ?? 100, privateTraining.dailyInviteLimit ?? 300],
    )
  }
  signedIn.id = admin
  return { companyId, admin }
}

async function staffMember(companyId: string, email: string, status: 'active' | 'withdrawn' = 'active') {
  sequence += 1
  const profileId = await fixtures.createProfile(db.query, 'Placeholder Staff Member')
  await db.query(
    `insert into public.identity_accounts (profile_id, provider, provider_subject, email, email_verified) values ($1, 'cognito', $2, $3, true)`,
    [profileId, `placeholder-csv-sub-${sequence}`, email],
  )
  await db.query(
    `insert into public.company_training_learners (company_id, profile_id, status, consent_version, consented_at, withdrawn_at)
     values ($1, $2, $3, 'company-training-v1', now(), case when $3 = 'withdrawn' then now() end)`,
    [companyId, profileId, status],
  )
  return profileId
}

/** Invitations the organization already sent in the last 24 hours (placeholder addresses). */
async function alreadySent(companyId: string, admin: string, count: number, prefix = 'earlier') {
  await db.query(
    `insert into public.company_training_invitations (company_id, email, invited_by, expires_at, email_status)
     select $1::uuid, $3 || '-' || lpad(n::text, 3, '0') || '@example.test', $2::uuid, now() + interval '30 days', 'sent'
     from generate_series(1, $4::int) as n`,
    [companyId, admin, `${prefix}-${sequence}`, count],
  )
}

function csv(count: number, options: { from?: number; header?: boolean } = {}) {
  const from = options.from ?? 1
  const lines = Array.from({ length: count }, (_, index) => {
    const n = from + index
    return `crew-${String(n).padStart(3, '0')}-${sequence}@example.test,Rank ${n},MV Placeholder ${n % 3}`
  })
  return [...(options.header === false ? [] : ['Email,Rank,Vessel']), ...lines].join('\n')
}

async function pending(companyId: string) {
  return db.query(`select email, rank, vessel, email_status from public.company_training_invitations where company_id = $1 and status = 'pending' order by email`, [companyId])
}

beforeEach(() => {
  signedIn.id = ''
})

describe('staff CSV import (private training 3b)', () => {
  it('previews each row with one plain error and writes nothing', async () => {
    const { companyId, admin } = await organization()
    const staffEmail = `staff-${sequence}@example.test`
    await staffMember(companyId, staffEmail)
    await crewRepository.invite({ actorId: admin }, companyId, { emails: ['crew-invited@example.test'] })
    const before = await db.query(`select count(*)::int as count from public.company_training_invitations where company_id = $1`, [companyId])
    const audits = await db.query(`select count(*)::int as count from public.audit_events where target_id = $1`, [companyId])

    const result = await previewCrewCsvAction(companyId, [
      'email,rank,vessel',
      'crew-001@example.test,Master,"MV Placeholder, One"',
      'not-an-email,Master,',
      'Crew-001@Example.test,Bosun,',
      `${staffEmail.toUpperCase()},Bosun,`,
      'crew-invited@example.test,Bosun,',
      `crew-002@example.test,${'r'.repeat(81)},`,
      `crew-003@example.test,Bosun,${'v'.repeat(81)}`,
    ].join('\n'))
    if (!result.ok) throw new Error(result.error)
    expect(result.preview).toMatchObject({ total: 7, ready: 1, withErrors: 6, limits: { dailyLimit: 300, dailyLeft: 299, staffLimit: null, staffLeft: null } })
    expect(result.preview.rows.map((row) => [row.row, row.error])).toEqual([
      [2, null],
      [3, 'Not a valid email address'],
      [4, 'Same email as row 2 in this file'],
      [5, 'Already on your staff list'],
      [6, 'Already invited and waiting for an answer'],
      [7, 'Rank is longer than 80 characters'],
      [8, 'Vessel is longer than 80 characters'],
    ])
    expect(result.preview.rows[0]).toEqual({ row: 2, email: 'crew-001@example.test', rank: 'Master', vessel: 'MV Placeholder, One', error: null })
    expect(await db.query(`select count(*)::int as count from public.company_training_invitations where company_id = $1`, [companyId])).toEqual(before)
    expect(await db.query(`select count(*)::int as count from public.audit_events where target_id = $1`, [companyId])).toEqual(audits)

    expect(await previewCrewCsvAction(companyId, csv(501))).toEqual({ ok: false, error: 'This file has 501 rows. Add up to 500 people at a time: split the file and import the rest separately.' })
  }, 120_000)

  it('is only for owners, administrators and learning managers', async () => {
    const { companyId } = await organization()
    const recruiter = await fixtures.createProfile(db.query, 'Placeholder Recruiter')
    await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'recruiter', now())`, [companyId, recruiter])
    signedIn.id = recruiter
    expect(await previewCrewCsvAction(companyId, csv(2))).toMatchObject({ ok: false })
    expect(await sendCrewCsvAction(companyId, csv(2))).toMatchObject({ ok: false })
    await expect(crewRepository.previewInvites({ actorId: recruiter }, companyId, ['crew-001@example.test'])).rejects.toMatchObject({ code: 'company_training_not_allowed' })
    expect(await pending(companyId)).toEqual([])
  }, 120_000)

  it('sends the OK rows with each row’s own rank and vessel, skips the rest, and audits counts only', async () => {
    const { companyId } = await organization()
    const text = [csv(3), 'not-an-email,Master,MV Placeholder', `crew-001-${sequence}@example.test,Cook,MV Duplicate`].join('\n')
    const result = await sendCrewCsvAction(companyId, text)
    expect(result).toEqual({ ok: true, message: 'Sent 3 invitations. Each person gets an email to accept. 2 rows were skipped because of a problem.' })
    expect(await pending(companyId)).toEqual([
      { email: `crew-001-${sequence}@example.test`, rank: 'Rank 1', vessel: 'MV Placeholder 1', email_status: 'pending' },
      { email: `crew-002-${sequence}@example.test`, rank: 'Rank 2', vessel: 'MV Placeholder 2', email_status: 'pending' },
      { email: `crew-003-${sequence}@example.test`, rank: 'Rank 3', vessel: 'MV Placeholder 0', email_status: 'pending' },
    ])
    const audits = await db.query(`select metadata from public.audit_events where action = 'company_training.invited' and target_id = $1`, [companyId])
    expect(audits).toEqual([{ metadata: { source: 'csv', rows: 5, invited: 3, skipped: 2 } }])
    expect(JSON.stringify(audits)).not.toContain('@')

    // Sending the same file again: everyone is already invited, nothing new goes out.
    expect(await sendCrewCsvAction(companyId, text)).toEqual({ ok: false, error: 'No rows are ready to invite. Fix the rows with a problem and check the list again.' })
  }, 120_000)

  it('inserts in batches of 50: 120 rows are 3 batches', async () => {
    const { companyId, admin } = await organization()
    let inserts = 0
    const counting = createCrewRepository({
      query: db.query,
      transaction: (work) => db.transaction((query) => work(async (text, values) => {
        if (/insert into public\.company_training_invitations/.test(text)) inserts += 1
        return query(text, values)
      })),
    })
    const entries = Array.from({ length: 120 }, (_, index) => ({ email: `crew-${String(index + 1).padStart(3, '0')}-${sequence}@example.test`, rank: `Rank ${index + 1}`, vessel: null }))
    const outcome = await counting.inviteFromCsv({ actorId: admin }, companyId, { entries, rows: 120 })
    expect(outcome).toEqual({ invited: 120, alreadyInCrew: 0, alreadyInvited: 0, batches: 3, left: 0, stoppedBy: null, limit: null })
    expect(inserts).toBe(3)
    expect(await pending(companyId)).toHaveLength(120)
    const [row] = await db.query(`select rank, vessel from public.company_training_invitations where company_id = $1 and email = $2`, [companyId, `crew-120-${sequence}@example.test`])
    expect(row).toEqual({ rank: 'Rank 120', vessel: null })
  }, 120_000)

  it('keeps the old paste box working with one vessel and rank for the batch', async () => {
    const { companyId, admin } = await organization()
    expect(await crewRepository.invite({ actorId: admin }, companyId, { emails: ['crew-a@example.test', 'crew-b@example.test'], vessel: 'MT Placeholder', rank: 'Cadet' }))
      .toEqual({ invited: 2, alreadyInCrew: 0, alreadyInvited: 0 })
    expect(await crewRepository.invite({ actorId: admin }, companyId, { emails: ['crew-a@example.test', { email: 'crew-c@example.test', rank: 'Oiler' }] }))
      .toEqual({ invited: 1, alreadyInCrew: 0, alreadyInvited: 1 })
    expect(await pending(companyId)).toEqual([
      { email: 'crew-a@example.test', rank: 'Cadet', vessel: 'MT Placeholder', email_status: 'pending' },
      { email: 'crew-b@example.test', rank: 'Cadet', vessel: 'MT Placeholder', email_status: 'pending' },
      { email: 'crew-c@example.test', rank: 'Oiler', vessel: null, email_status: 'pending' },
    ])
    const [audit] = await db.query(`select metadata from public.audit_events where action = 'company_training.invited' and target_id = $1 order by created_at limit 1`, [companyId])
    expect(audit!.metadata).toEqual({ invited: 2, alreadyInCrew: 0, alreadyInvited: 0 })
  }, 120_000)

  it('applies the daily limit: 300 by default, part way for a CSV and as a refusal for the paste box', async () => {
    const { companyId, admin } = await organization()
    await alreadySent(companyId, admin, 290)
    const result = await sendCrewCsvAction(companyId, csv(25))
    expect(result).toEqual({
      ok: true,
      message: 'Sent 10 invitations. Each person gets an email to accept. 15 people are left to invite. Your organization can send 300 invitations in 24 hours. Import the same file again tomorrow: people already invited are skipped.',
    })
    expect(await db.query(`select count(*)::int as count from public.company_training_invitations where company_id = $1 and email like 'crew-%'`, [companyId])).toEqual([{ count: 10 }])
    const [audit] = await db.query(`select metadata from public.audit_events where action = 'company_training.invited' and target_id = $1`, [companyId])
    expect(audit!.metadata).toEqual({ source: 'csv', rows: 25, invited: 10, skipped: 15 })

    await expect(crewRepository.invite({ actorId: admin }, companyId, { emails: ['crew-late@example.test'] })).rejects.toMatchObject({ code: 'invite_daily_limit', limit: 300 })
    expect(await inviteCrewAction(companyId, { emails: 'crew-late@example.test' })).toEqual({
      ok: false,
      error: 'Your organization can send 300 invitations in 24 hours, and that would go over it. Invite fewer people, or try again tomorrow.',
    })
  }, 120_000)

  it('uses the organization’s own daily limit when a site admin has raised it to 500', async () => {
    const { companyId, admin } = await organization({ enabled: true, dailyInviteLimit: 500, staffLimit: 10_000 })
    await alreadySent(companyId, admin, 290)
    const preview = await previewCrewCsvAction(companyId, csv(250))
    expect(preview).toMatchObject({ ok: true, preview: { ready: 250, limits: { dailyLimit: 500, dailyLeft: 210 } } })
    const outcome = await crewRepository.inviteFromCsv({ actorId: admin }, companyId, {
      entries: Array.from({ length: 250 }, (_, index) => ({ email: `crew-${index + 1}-${sequence}@example.test` })),
      rows: 250,
    })
    expect(outcome).toMatchObject({ invited: 210, left: 40, stoppedBy: 'daily_limit', limit: 500, batches: 5 })
    // The paste box follows the same limit.
    await expect(crewRepository.invite({ actorId: admin }, companyId, { emails: ['crew-late@example.test'] })).rejects.toMatchObject({ code: 'invite_daily_limit', limit: 500 })

    const other = await organization({ enabled: false, dailyInviteLimit: 500 })
    await alreadySent(other.companyId, other.admin, 300)
    expect(await crewRepository.invite({ actorId: other.admin }, other.companyId, { emails: ['crew-more@example.test'] })).toEqual({ invited: 1, alreadyInCrew: 0, alreadyInvited: 0 })
  }, 120_000)

  it('applies the staff limit only while private training is on', async () => {
    // Staff limit 6: two active, one withdrawn and one open invitation already count, so two more fit.
    const { companyId, admin } = await organization({ enabled: true, staffLimit: 6 })
    await staffMember(companyId, `active-a-${sequence}@example.test`)
    await staffMember(companyId, `active-b-${sequence}@example.test`)
    await staffMember(companyId, `withdrawn-${sequence}@example.test`, 'withdrawn')
    await crewRepository.invite({ actorId: admin }, companyId, { emails: ['crew-open@example.test'] })

    const preview = await previewCrewCsvAction(companyId, csv(5))
    expect(preview).toMatchObject({ ok: true, preview: { ready: 5, limits: { staffLimit: 6, staffLeft: 2 } } })
    await expect(crewRepository.invite({ actorId: admin }, companyId, { emails: ['crew-x@example.test', 'crew-y@example.test', 'crew-z@example.test'] }))
      .rejects.toMatchObject({ code: 'invite_staff_limit', limit: 6 })
    expect(await inviteCrewAction(companyId, { emails: 'crew-x@example.test crew-y@example.test crew-z@example.test' }))
      .toEqual({ ok: false, error: 'Your staff limit is 6. Remove people or ask Sea N Shore to raise it.' })

    expect(await sendCrewCsvAction(companyId, csv(5))).toEqual({
      ok: true,
      message: 'Sent 2 invitations. Each person gets an email to accept. 3 people are left to invite. Your staff limit is 6. Remove people or ask Sea N Shore to raise it.',
    })
    expect(await sendCrewCsvAction(companyId, csv(3, { from: 3 }))).toEqual({
      ok: false,
      error: 'No invitations were sent. 3 people are left to invite. Your staff limit is 6. Remove people or ask Sea N Shore to raise it.',
    })

    // Switched off (or ended): the staff limit no longer applies; the organization keeps its daily limit.
    await db.query(`update public.company_private_training set enabled = false where company_id = $1`, [companyId])
    expect(await sendCrewCsvAction(companyId, csv(3, { from: 3 }))).toMatchObject({ ok: true, message: expect.stringContaining('Sent 3 invitations.') })
    await db.query(`update public.company_private_training set enabled = true, ends_at = now() - interval '1 day' where company_id = $1`, [companyId])
    expect(await crewRepository.invite({ actorId: admin }, companyId, { emails: ['crew-after-end@example.test'] })).toMatchObject({ invited: 1 })

    // No private training at all: unchanged.
    const plain = await organization()
    for (const n of [1, 2, 3]) await staffMember(plain.companyId, `plain-${n}-${sequence}@example.test`)
    expect(await crewRepository.previewInvites({ actorId: plain.admin }, plain.companyId, [])).toMatchObject({ limits: { staffLimit: null, staffLeft: null } })
    expect(await sendCrewCsvAction(plain.companyId, csv(120))).toMatchObject({ ok: true, message: expect.stringContaining('Sent 120 invitations.') })
  }, 180_000)
})
