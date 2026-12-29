import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createHiringRepository, type HiringJobInput } from './hiring-repository'
import { sweepJobClosingReminders } from './job-closing-reminders'
import { jobClosingSoonDedupeKey } from './job-closing-soon-copy'

/**
 * Owner, 29 Dec 2026 (point 5) against the real schema (PGlite, every migration): the hourly sweep tells the poster of
 * each live job 2 days before it closes to applications, once. It waits quietly until the notification type is added
 * (migration 0133, in its own PR: left out here, then its statement applied as the migrate run would). Placeholder
 * data only.
 */
const TYPE_MIGRATION = '0133_job_closing_soon_notification_type.sql'
const TYPE_MIGRATION_SQL = `alter type public.network_notification_type add value if not exists 'job_closing_soon';`
let db: TestDatabase
let poster: string
let recruiter: string
let formerRecruiter: string
let companyId: string
let sequence = 0

const query = (text: string, values?: readonly unknown[]) => db.query(text, values)
const transaction = <T,>(work: (run: typeof query) => Promise<T>) => db.transaction((tx) => work(tx))
const today = '2027-03-10'

function jobInput(overrides: Partial<HiringJobInput> = {}): HiringJobInput {
  sequence += 1
  return {
    publisherType: 'organization', companyId, title: `Placeholder Second Officer ${sequence}`, domain: 'sea', department: null, rank: null,
    vesselTypes: [], location: null, regions: [], summary: 'Placeholder summary.', description: 'Placeholder description.',
    requirements: null, experienceMinYears: null, experienceMaxYears: null, joiningFrom: null, joiningUntil: null, salaryMin: null,
    salaryMax: null, salaryCurrency: null, salaryPeriod: null, urgent: false, easyApply: true, applyUntil: null, status: 'published',
    certificates: [], visas: [], ...overrides,
  }
}

/** A job with these dates (set straight in the table, so past dates are possible) and, optionally, another poster. */
async function job(dates: { applyUntil?: string | null; joiningFrom?: string | null; joiningUntil?: string | null }, options: {
  status?: 'published' | 'draft' | 'closed'
  company?: boolean
  postedBy?: string
  deleted?: boolean
} = {}) {
  const repo = createHiringRepository({ query, transaction })
  // Posted through the organization, then made personal where asked (a personal recruiter needs a verification).
  const id = await repo.createJob(poster, jobInput({ publisherType: 'organization', companyId }))
  await db.query(
    `update public.jobs
     set apply_until = $2::date, joining_from = $3::date, joining_until = $4::date, status = $5::public.job_listing_status,
         created_by_user_id = $6, deleted_at = case when $7 then now() else null end,
         company_id = case when $8 then company_id else null end
     where id = $1`,
    [id, dates.applyUntil ?? null, dates.joiningFrom ?? null, dates.joiningUntil ?? null, options.status ?? 'published', options.postedBy ?? poster, options.deleted ?? false, options.company ?? false],
  )
  return id
}

async function notices() {
  return await db.query(
    `select recipient_id, notification_type::text as type, details, dedupe_key, actor_id
     from public.notifications where notification_type::text = 'job_closing_soon' order by dedupe_key`,
  ) as Array<{ recipient_id: string; type: string; details: Record<string, string>; dedupe_key: string; actor_id: string | null }>
}

let jobs: Record<string, string>

beforeAll(async () => {
  db = await createTestDatabase({ skipMigrations: [TYPE_MIGRATION] })
  const profiles = await db.query(
    `insert into public.profiles (id, full_name)
     values (gen_random_uuid(), 'Placeholder Poster'), (gen_random_uuid(), 'Placeholder Recruiter'), (gen_random_uuid(), 'Placeholder Former Recruiter')
     returning id`,
  )
  ;[poster, recruiter, formerRecruiter] = profiles.map((row) => String(row.id)) as [string, string, string]
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ('placeholder-lines', 'Placeholder Lines', $1, true) returning id`,
    [poster],
  )
  companyId = String(company!.id)
  await db.query(
    `insert into public.company_members (company_id, user_id, role, approved_at)
     values ($1, $2, 'owner', now()), ($1, $3, 'recruiter', now()), ($1, $4, 'recruiter', null)`,
    [companyId, poster, recruiter, formerRecruiter],
  )

  jobs = {
    joiningIn2Days: await job({ joiningFrom: '2027-03-12', applyUntil: '2027-03-20' }),
    applyToday: await job({ applyUntil: '2027-03-10' }),
    joiningIn3Days: await job({ joiningFrom: '2027-03-13' }),
    alreadyClosed: await job({ joiningFrom: '2027-03-09' }),
    noDates: await job({}),
    draft: await job({ joiningFrom: '2027-03-11' }, { status: 'draft' }),
    archived: await job({ joiningFrom: '2027-03-11' }, { status: 'closed' }),
    deleted: await job({ joiningFrom: '2027-03-11' }, { deleted: true }),
    organizationRecruiter: await job({ applyUntil: '2027-03-11', joiningFrom: '2027-03-25' }, { company: true, postedBy: recruiter }),
    organizationFormer: await job({ applyUntil: '2027-03-11' }, { company: true, postedBy: formerRecruiter }),
    joiningWindow: await job({ joiningFrom: '2027-03-01', joiningUntil: '2027-03-11' }),
  }
}, 120_000)

afterAll(async () => {
  await db?.close()
})

describe('job closing reminders (point 5)', () => {
  it('waits quietly until the job_closing_soon notification type exists', async () => {
    await expect(sweepJobClosingReminders(query, { today })).resolves.toEqual({ disabled: 'migration_missing', due: 0, notified: 0 })
    expect(await db.query(`select count(*)::int as count from public.notifications`)).toEqual([{ count: 0 }])
  })

  it('notifies the poster of each live job that closes within 2 days, once, naming the date that closes it', async () => {
    await db.query(TYPE_MIGRATION_SQL)

    await expect(sweepJobClosingReminders(query, { today })).resolves.toEqual({ due: 4, notified: 4 })
    const sent = await notices()
    expect(sent.map((row) => row.dedupe_key).sort()).toEqual([
      jobClosingSoonDedupeKey(jobs.joiningIn2Days!, 'joining_passed', '2027-03-12'),
      jobClosingSoonDedupeKey(jobs.applyToday!, 'apply_by_passed', '2027-03-10'),
      jobClosingSoonDedupeKey(jobs.organizationRecruiter!, 'apply_by_passed', '2027-03-11'),
      jobClosingSoonDedupeKey(jobs.joiningWindow!, 'joining_passed', '2027-03-11'),
    ].sort())
    const joining = sent.find((row) => row.details.jobId === jobs.joiningIn2Days)!
    expect(joining).toMatchObject({ recipient_id: poster, type: 'job_closing_soon', actor_id: null })
    expect(joining.details).toEqual({ jobId: jobs.joiningIn2Days, jobTitle: expect.stringMatching(/^Placeholder Second Officer/), reason: 'joining_passed', lastDay: '2027-03-12' })
    expect(sent.find((row) => row.details.jobId === jobs.organizationRecruiter)!.recipient_id).toBe(recruiter)
    expect(sent.some((row) => row.recipient_id === formerRecruiter)).toBe(false)
  })

  it('never sends the same notice twice, however often the hourly sweep runs', async () => {
    await expect(sweepJobClosingReminders(query, { today })).resolves.toEqual({ due: 4, notified: 0 })
    await expect(sweepJobClosingReminders(query, { today })).resolves.toEqual({ due: 4, notified: 0 })
    expect(await notices()).toHaveLength(4)
  })

  it('the next day sends only what has newly come within 2 days', async () => {
    await expect(sweepJobClosingReminders(query, { today: '2027-03-11' })).resolves.toEqual({ due: 4, notified: 1 })
    const sent = await notices()
    expect(sent).toHaveLength(5)
    expect(sent.map((row) => row.details.jobId)).toContain(jobs.joiningIn3Days)
  })

  it('sends a new notice when the employer moves the date, and none for the old one again', async () => {
    await db.query(`update public.jobs set joining_from = '2027-03-13' where id = $1`, [jobs.joiningIn2Days])
    await expect(sweepJobClosingReminders(query, { today: '2027-03-11' })).resolves.toEqual({ due: 4, notified: 1 })
    const forJob = (await notices()).filter((row) => row.details.jobId === jobs.joiningIn2Days).map((row) => row.details.lastDay)
    expect(forJob.sort()).toEqual(['2027-03-12', '2027-03-13'])
  })
})
