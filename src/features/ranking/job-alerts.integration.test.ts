import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createJobsRepository } from '@/features/jobs/repository'
import { createJobAlertSender } from './job-alerts'
import { createJobCandidateSuggestions } from './job-candidates'
import { createRankingEmailPreferences, createRankingEmailRepository, createRankingEmailWorker } from './ranking-email-sending'

/**
 * Round G (G3) against the real schema (PGlite, every migration): the job alert sender sends only
 * new, eligible jobs, at most 10, never twice, nothing when nothing is new, and never to a member
 * who turned the emails off; Suggested candidates lists only members who opted in. Placeholder data.
 */
let db: TestDatabase
let sequence = 0
const at = new Date('2026-10-13T03:00:00.000Z')

beforeAll(async () => {
  db = await createTestDatabase()
  await db.query(`alter table public.profiles drop constraint if exists profiles_completed_identity_check`)
}, 120_000)

afterAll(async () => {
  await db?.close()
})

const query = (text: string, values?: readonly unknown[]) => db.query(text, values) as Promise<Array<Record<string, unknown>>>
const transaction = <T,>(work: (run: typeof query) => Promise<T>) => work(query)

async function member(input: { roleKey?: string; admin?: boolean; email?: boolean } = {}) {
  sequence += 1
  const rows = await db.query(
    `insert into public.profiles (id, full_name, slug, onboarding_completed_at, role_key, profile_type)
     values (gen_random_uuid(), $1, $2, now(), $3, 'seafarer') returning id`,
    [`Placeholder Member ${sequence}`, `placeholder-member-${sequence}`, input.roleKey ?? 'second_officer'],
  )
  const id = rows[0]!.id as string
  if (input.email !== false) {
    await db.query(
      `insert into public.identity_accounts (profile_id, provider, provider_subject, email, email_verified) values ($1, 'cognito', $2, $3, true)`,
      [id, `placeholder-sub-${sequence}`, `placeholder-${sequence}@example.invalid`],
    )
  }
  if (input.admin) await db.query(`insert into public.user_roles (user_id, role) values ($1, 'administrator')`, [id])
  return id
}

async function job(recruiter: string, input: { title?: string; roleKeys?: string[]; publishedAt?: Date; applyUntil?: string | null; minMatch?: number } = {}) {
  sequence += 1
  const rows = await db.query(
    `insert into public.jobs (title, company_name, summary, description, status, created_by_user_id, job_domain, department_key, accepted_role_keys, published_at, created_at, apply_until, min_match_to_apply)
     values ($1, 'Placeholder Lines', 'Placeholder summary', 'Placeholder description', 'published', $2, 'sea', 'deck_officers', $3::text[], $4, $4, $5, $6)
     returning id`,
    [input.title ?? `Placeholder Officer role ${sequence}`, recruiter, input.roleKeys ?? ['second_officer'], (input.publishedAt ?? new Date(at.getTime() - 3_600_000)).toISOString(), input.applyUntil ?? null, input.minMatch ?? 70],
  )
  return rows[0]!.id as string
}

async function alert(userId: string, frequency = 'daily', createdAt = new Date(at.getTime() - 3 * 86_400_000)) {
  const rows = await db.query(
    `insert into public.job_alerts (user_id, name, filters, frequency, created_at) values ($1, 'Placeholder alert', '{"mode":"for-you","ranks":[]}'::jsonb, $2, $3) returning id`,
    [userId, frequency, createdAt.toISOString()],
  )
  return rows[0]!.id as string
}

function sender(mode: 'off' | 'admins' | 'everyone' = 'everyone', now = at) {
  return createJobAlertSender({ query, transaction, jobs: createJobsRepository({ query: query as never }), modeFor: async () => mode, now: () => now })
}

beforeEach(async () => {
  for (const table of ['ranking_emails', 'job_alert_deliveries', 'member_email_topics', 'notifications', 'job_alerts', 'job_applications', 'jobs', 'member_preferences', 'user_roles', 'identity_accounts', 'maritime_profiles', 'profiles']) {
    await db.query(`delete from public.${table}`)
  }
})

describe('job alert sender (round G)', () => {
  it('queues new eligible jobs only, best first, at most 10, with an in-app notification', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const seafarer = await member()
    await alert(seafarer)
    for (let index = 0; index < 12; index += 1) await job(recruiter)
    const ineligible = await job(recruiter, { title: 'Placeholder Master role', roleKeys: ['master'] })
    const closed = await job(recruiter, { applyUntil: '2026-10-01' })
    const old = await job(recruiter, { publishedAt: new Date(at.getTime() - 20 * 86_400_000) })

    expect(await sender().run()).toMatchObject({ alerts: 1, queued: 1 })
    const emails = await db.query(`select recipient_id, topic, payload from public.ranking_emails`)
    expect(emails).toHaveLength(1)
    const payload = emails[0]!.payload as { jobs: Array<{ id: string }> }
    expect(payload.jobs).toHaveLength(10)
    const ids = payload.jobs.map((item) => item.id)
    for (const excluded of [ineligible, closed, old]) expect(ids).not.toContain(excluded)
    const notifications = await db.query(`select notification_type::text as type, details from public.notifications where recipient_id = $1`, [seafarer])
    expect(notifications).toEqual([{ type: 'job_alert_match', details: expect.objectContaining({ count: 10 }) }])
  })

  it('is idempotent: running again (same day, or after a reset of the schedule) sends nothing twice', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const seafarer = await member()
    const alertId = await alert(seafarer)
    await job(recruiter)
    await job(recruiter)
    await sender().run()
    expect(await sender().run()).toMatchObject({ alerts: 0 })
    // Even when the alert is looked at again (schedule cleared), the delivered jobs are not resent.
    await db.query(`update public.job_alerts set last_checked_at = null, last_sent_at = null where id = $1`, [alertId])
    expect(await sender(undefined, new Date(at.getTime() + 86_400_000)).run()).toMatchObject({ alerts: 1, queued: 0, empty: 1 })
    expect((await db.query(`select count(*)::int as n from public.ranking_emails`))[0]!.n).toBe(1)
    expect((await db.query(`select count(*)::int as n from public.job_alert_deliveries`))[0]!.n).toBe(2)
  })

  it('never alerts a job whose minimum match to apply the member does not meet', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const seafarer = await member()
    await alert(seafarer)
    // Round 12 scores the vessel mismatch below 100; matching v2 still calls both jobs eligible.
    await db.query(`insert into public.maritime_profiles (user_id, vessel_types) values ($1, array['Bulk Carrier'])`, [seafarer])
    const open = await job(recruiter, { minMatch: 0 })
    const gated = await job(recruiter, { minMatch: 100 })
    await db.query(`update public.jobs set vessel_types = array['Oil Tanker'] where id = any($1::uuid[])`, [[open, gated]])
    expect(await sender().run()).toMatchObject({ alerts: 1, queued: 1 })
    const [email] = await db.query(`select payload from public.ranking_emails`)
    const ids = (email!.payload as { jobs: Array<{ id: string }> }).jobs.map((item) => item.id)
    expect(ids).toContain(open)
    expect(ids).not.toContain(gated)
  })

  it('sends nothing when nothing new matches', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const seafarer = await member()
    await alert(seafarer)
    await job(recruiter, { roleKeys: ['master'] })
    expect(await sender().run()).toMatchObject({ alerts: 1, queued: 0, empty: 1 })
    expect((await db.query(`select count(*)::int as n from public.ranking_emails`))[0]!.n).toBe(0)
  })

  it('respects unsubscribe: a member who turned job alert emails off gets nothing queued or sent', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const seafarer = await member()
    await alert(seafarer)
    await job(recruiter)
    await sender().run()
    const [email] = await db.query(`select id from public.ranking_emails`)
    // One-click unsubscribe from that email turns the topic off for its recipient only.
    expect(await createRankingEmailPreferences({ query: query as never }).unsubscribeWithToken(String(email!.id))).toBe('job_alerts')
    const sent: string[] = []
    const worker = createRankingEmailWorker({
      repository: createRankingEmailRepository({ query: query as never, transaction: transaction as never }),
      resend: { sendEmail: async (input) => { sent.push(input.subject); return { messageId: 'placeholder' } } },
    })
    expect(await worker.runSweep()).toMatchObject({ claimed: 1, sent: 0, skipped: 1 })
    expect(sent).toEqual([])
    // Tomorrow's new job is not even queued.
    await job(recruiter, { publishedAt: new Date(at.getTime() + 3_600_000) })
    expect(await sender(undefined, new Date(at.getTime() + 86_400_000)).run()).toMatchObject({ alerts: 0 })
  })

  it('sends a queued alert once, with one-click unsubscribe headers', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const seafarer = await member()
    await alert(seafarer)
    await job(recruiter)
    await sender().run()
    const sent: Array<{ subject: string; headers?: Array<{ Name: string; Value: string }>; idempotencyKey?: string }> = []
    const worker = createRankingEmailWorker({
      repository: createRankingEmailRepository({ query: query as never, transaction: transaction as never }),
      resend: { sendEmail: async (input) => { sent.push(input); return { messageId: 'placeholder' } } },
      siteUrl: 'https://seanshore.example',
    })
    expect(await worker.runSweep()).toMatchObject({ sent: 1 })
    expect(await worker.runSweep()).toMatchObject({ claimed: 0 })
    expect(sent).toHaveLength(1)
    expect(sent[0]!.subject).toBe('1 new job for “Placeholder alert”')
    expect(sent[0]!.headers).toContainEqual({ Name: 'List-Unsubscribe-Post', Value: 'List-Unsubscribe=One-Click' })
    expect(sent[0]!.idempotencyKey).toMatch(/^ranking-email\//)
  })

  it('covers administrators only while the switch is on for admins', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const admin = await member({ admin: true })
    const seafarer = await member()
    await alert(admin)
    await alert(seafarer)
    await job(recruiter)
    expect(await sender('admins').run()).toMatchObject({ alerts: 1, queued: 1 })
    expect((await db.query(`select recipient_id from public.ranking_emails`)).map((row) => row.recipient_id)).toEqual([admin])
  })

  it('waits until 02:00 UTC and sends weekly alerts on Mondays only', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const seafarer = await member()
    await alert(seafarer, 'weekly')
    await job(recruiter)
    expect(await sender('everyone', new Date('2026-10-13T01:00:00.000Z')).run()).toEqual({ alerts: 0, instant: 0, queued: 0, empty: 0, duplicate: 0, failed: 0, waiting: true })
    // 13 October 2026 is a Tuesday.
    expect(await sender().run()).toMatchObject({ alerts: 0 })
    await job(recruiter, { publishedAt: new Date('2026-10-18T10:00:00.000Z') })
    expect(await sender('everyone', new Date('2026-10-19T03:00:00.000Z')).run()).toMatchObject({ alerts: 1, queued: 1 })
  })
})

describe('instant job alerts (bug fix, Dec: "Instant" used to send daily)', () => {
  /** 13 October 2026 (a Tuesday) at hh:mm UTC, or another day. */
  const T = (time: string, day = '2026-10-13') => new Date(`${day}T${time}:00.000Z`)
  const emails = async () => db.query(`select recipient_id, dedupe_key, payload from public.ranking_emails order by created_at, dedupe_key`)
  const jobIds = (row: Record<string, unknown> | undefined) => (row!.payload as { jobs: Array<{ id: string }> }).jobs.map((item) => item.id)

  it('emails an instant subscriber within one pass of a matching job being published, once', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const seafarer = await member()
    const alertId = await alert(seafarer, 'instant')
    // Nothing published yet: the instant alert is not even looked at.
    expect(await sender('everyone', T('10:00')).run()).toMatchObject({ instant: 0, queued: 0 })
    const posted = await job(recruiter, { publishedAt: T('10:05') })

    expect(await sender('everyone', T('10:15')).run()).toMatchObject({ instant: 1, queued: 1 })
    const [email] = await emails()
    expect(email).toMatchObject({ recipient_id: seafarer, dedupe_key: `job_alert/${alertId}/instant/${T('10:15').toISOString()}` })
    expect(jobIds(email)).toEqual([posted])
    expect(await db.query(`select notification_type::text as type from public.notifications where recipient_id = $1`, [seafarer])).toEqual([{ type: 'job_alert_match' }])

    // Later passes never send that job again.
    expect(await sender('everyone', T('10:30')).run()).toMatchObject({ instant: 0, queued: 0 })
    expect(await sender('everyone', T('11:30')).run()).toMatchObject({ queued: 0 })
    expect(await sender('everyone', T('03:00', '2026-10-14')).run()).toMatchObject({ queued: 0 })
    expect(await emails()).toHaveLength(1)
    expect((await db.query(`select count(*)::int as n from public.job_alert_deliveries`))[0]!.n).toBe(1)
  })

  it('leaves daily and weekly alerts on their schedule, and no subscriber gets a job twice', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const instantMember = await member()
    const dailyMember = await member()
    const weeklyMember = await member()
    await alert(instantMember, 'instant')
    await alert(dailyMember, 'daily')
    await alert(weeklyMember, 'weekly')
    // The morning pass: the daily alert is looked at (nothing new yet), as before.
    expect(await sender('everyone', T('03:00')).run()).toMatchObject({ alerts: 1, instant: 0, queued: 0, empty: 1 })
    const posted = await job(recruiter, { publishedAt: T('10:05') })

    // Only the instant subscriber hears today.
    expect(await sender('everyone', T('10:15')).run()).toMatchObject({ alerts: 1, instant: 1, queued: 1 })
    expect((await emails()).map((row) => row.recipient_id)).toEqual([instantMember])

    // Tomorrow morning the daily subscriber gets it, once; the instant subscriber nothing more.
    expect(await sender('everyone', T('03:00', '2026-10-14')).run()).toMatchObject({ queued: 1 })
    expect(await sender('everyone', T('03:15', '2026-10-14')).run()).toMatchObject({ queued: 0 })
    const sent = await emails()
    expect(sent.map((row) => row.recipient_id)).toEqual([instantMember, dailyMember])
    expect(sent.map(jobIds)).toEqual([[posted], [posted]])
    expect(sent[1]!.dedupe_key).toMatch(/^job_alert\/[0-9a-f-]+\/2026-10-14$/)

    // The weekly subscriber hears on Monday, as before.
    expect(await sender('everyone', T('03:00', '2026-10-19')).run()).toMatchObject({ queued: 1 })
    expect((await emails()).map((row) => row.recipient_id)).toEqual([instantMember, dailyMember, weeklyMember])
  })

  it('sends at most one email an hour per alert; a job posted in between goes in the next one', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const seafarer = await member()
    await alert(seafarer, 'instant')
    const first = await job(recruiter, { publishedAt: T('10:05') })
    expect(await sender('everyone', T('10:15')).run()).toMatchObject({ queued: 1 })
    const second = await job(recruiter, { publishedAt: T('10:20') })
    expect(await sender('everyone', T('10:30')).run()).toMatchObject({ instant: 0, queued: 0 })
    expect(await sender('everyone', T('11:00')).run()).toMatchObject({ instant: 0, queued: 0 })
    expect(await sender('everyone', T('11:15')).run()).toMatchObject({ instant: 1, queued: 1 })
    expect((await emails()).map(jobIds)).toEqual([[first], [second]])
  })

  it('queues one email when two workers process the same instant alert in one pass', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const seafarer = await member()
    await alert(seafarer, 'instant')
    await job(recruiter, { publishedAt: T('10:05') })
    const at = T('10:15')
    const [due] = await sender('everyone', at).dueInstantAlerts('everyone', at)
    // Both workers find the same new job before either sends: the second finds the send already claimed.
    const results = await Promise.all([sender('everyone', at).processAlert(due!, at), sender('everyone', at).processAlert(due!, at)])
    expect(results.sort()).toEqual(['duplicate', 'sent'])
    expect(await emails()).toHaveLength(1)
    // A worker that comes after the send finds the job already delivered.
    expect(await sender('everyone', at).processAlert(due!, at)).not.toBe('sent')
    expect(await emails()).toHaveLength(1)
  })

  it('picks up a job whose publishing committed just after a pass', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const seafarer = await member()
    const alertId = await alert(seafarer, 'instant')
    // The 10:15 pass looked before the job's transaction (published_at 10:10) committed.
    await db.query(`update public.job_alerts set last_checked_at = $2 where id = $1`, [alertId, T('10:15').toISOString()])
    const late = await job(recruiter, { publishedAt: T('10:10') })
    expect(await sender('everyone', T('10:30')).run()).toMatchObject({ instant: 1, queued: 1 })
    expect((await emails()).map(jobIds)).toEqual([[late]])
  })

  // Owner decision (Dec): instant alerts no longer wait for 02:00 UTC (07:30 IST); only daily and weekly ones do.
  // This replaces the earlier assertion that a pass before 02:00 sends nothing to instant subscribers.
  it('sends instant alerts before 02:00 UTC, while daily alerts still wait for 02:00', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const instantMember = await member()
    const dailyMember = await member()
    await alert(instantMember, 'instant')
    await alert(dailyMember, 'daily')
    const posted = await job(recruiter, { publishedAt: T('01:00') })

    // A pass at 01:15 UTC: the instant subscriber hears now; the daily alert is not even looked at.
    expect(await sender('everyone', T('01:15')).run()).toMatchObject({ alerts: 1, instant: 1, queued: 1, waiting: true })
    expect((await emails()).map((row) => row.recipient_id)).toEqual([instantMember])
    expect(await sender('everyone', T('01:45')).run()).toMatchObject({ alerts: 0, queued: 0, waiting: true })
    expect((await db.query(`select last_checked_at from public.job_alerts where user_id = $1`, [dailyMember]))[0]!.last_checked_at).toBeNull()

    // From 02:00 the daily subscriber gets it, once; the instant subscriber nothing more.
    expect(await sender('everyone', T('02:00')).run()).toMatchObject({ queued: 1 })
    expect(await sender('everyone', T('02:15')).run()).toMatchObject({ queued: 0 })
    const sent = await emails()
    expect(sent.map((row) => row.recipient_id)).toEqual([instantMember, dailyMember])
    expect(sent.map(jobIds)).toEqual([[posted], [posted]])
  })

  it('keeps the other rules at any hour: the job_alerts switch, the email switch, and only matching jobs', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const seafarer = await member()
    const unsubscribed = await member()
    const admin = await member({ admin: true })
    await alert(seafarer, 'instant')
    await alert(unsubscribed, 'instant')
    await alert(admin, 'instant')
    await db.query(`insert into public.member_email_topics (profile_id, topic, email_enabled) values ($1, 'job_alerts', false)`, [unsubscribed])
    const posted = await job(recruiter, { publishedAt: T('00:30') })
    await job(recruiter, { title: 'Placeholder Master role', roleKeys: ['master'], publishedAt: T('00:40') })

    // The switch is read first: off sends nothing, at any hour.
    expect(await sender('off', T('00:45')).run()).toEqual({ off: true })
    expect(await emails()).toHaveLength(0)
    // While the switch is on for administrators only, only the administrator hears.
    expect(await sender('admins', T('01:00')).run()).toMatchObject({ instant: 1, queued: 1 })
    expect(await sender('everyone', T('01:15')).run()).toMatchObject({ instant: 1, queued: 1 })
    const sent = await emails()
    expect(sent.map((row) => row.recipient_id).sort()).toEqual([admin, seafarer].sort())
    // The Master job is not one the Second Officers are eligible for.
    for (const row of sent) expect(jobIds(row)).toEqual([posted])
  })
})

describe('Suggested candidates (round G)', () => {
  it('lists only members who opted in to recruiters, never the recruiter, blocked members or applicants', async () => {
    const recruiter = await member({ roleKey: 'master' })
    const optedIn = await member()
    const notOptedIn = await member()
    const blocked = await member()
    const applied = await member()
    const ineligible = await member({ roleKey: 'chief_engineer' })
    for (const id of [optedIn, blocked, applied, ineligible, recruiter]) {
      await db.query(`insert into public.member_preferences (profile_id, open_to_recruiters) values ($1, true)`, [id])
    }
    await db.query(`insert into public.member_preferences (profile_id, open_to_recruiters) values ($1, false)`, [notOptedIn])
    await db.query(`insert into public.user_blocks (blocker_id, blocked_id) values ($1, $2)`, [blocked, recruiter])
    const jobId = await job(recruiter)
    await db.query(`insert into public.job_applications (job_id, applicant_id) values ($1, $2)`, [jobId, applied])
    const listing = await createJobsRepository({ query: query as never }).getPublishedJob(jobId)

    const found = await createJobCandidateSuggestions({ query }).list(recruiter, listing!)
    expect(found.map((candidate) => candidate.id)).toEqual([optedIn])
    expect(found[0]!.relationship.connection.kind).toBe('none')
    // Recruiter messaging exception: the candidate's "Who can message me" (default connections only) comes along.
    expect(found[0]!.messagePermission).toBe('connections')
    expect(found[0]!.match.reasons.join(' ')).not.toMatch(/visa/i)
  })
})
