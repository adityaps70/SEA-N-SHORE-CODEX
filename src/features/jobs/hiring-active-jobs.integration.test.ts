import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@/lib/db/test-database'
import { createHiringRepository, type HiringJobInput } from './hiring-repository'
import { createJobsRepository } from './repository'

/**
 * Owner, 2 Jan 2027, against the real schema (PGlite, every migration): the hiring dashboard's Active Jobs counts only
 * live jobs still taking applications (the same rule that closes a job by its joining date or last date to apply), and
 * an older job closed by its joining-until date opens again once a new joining date is saved. Placeholder data only.
 */
let db: TestDatabase
let owner: string
let companyId: string
let sequence = 0

const query = (text: string, values?: readonly unknown[]) => db.query(text, values)
const transaction = <T,>(work: (run: typeof query) => Promise<T>) => db.transaction((tx) => work(tx))
const hiring = () => createHiringRepository({ query, transaction })

function isoDate(offsetDays: number) {
  return new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

function jobInput(overrides: Partial<HiringJobInput> = {}): HiringJobInput {
  sequence += 1
  return {
    publisherType: 'organization', companyId, title: `Placeholder Bosun ${sequence}`, domain: 'sea', department: null, rank: null,
    vesselTypes: [], location: null, regions: [], summary: 'Placeholder summary.', description: 'Placeholder description.',
    requirements: null, experienceMinYears: null, experienceMaxYears: null, joiningFrom: null, joiningUntil: null, salaryMin: null,
    salaryMax: null, salaryCurrency: null, salaryPeriod: null, urgent: false, easyApply: true, applyUntil: null, status: 'published',
    certificates: [], visas: [], ...overrides,
  }
}

async function jobWithDates(dates: { applyUntil?: string | null; joiningFrom?: string | null; joiningUntil?: string | null }) {
  const id = await hiring().createJob(owner, jobInput())
  await db.query(
    `update public.jobs set apply_until = $2::date, joining_from = $3::date, joining_until = $4::date where id = $1`,
    [id, dates.applyUntil ?? null, dates.joiningFrom ?? null, dates.joiningUntil ?? null],
  )
  return id
}

beforeAll(async () => {
  db = await createTestDatabase()
  const [profile] = await db.query(`insert into public.profiles (id, full_name) values (gen_random_uuid(), 'Placeholder Recruiter') returning id`)
  owner = String(profile!.id)
  const [company] = await db.query(
    `insert into public.companies (slug, name, created_by, is_verified) values ('placeholder-marine', 'Placeholder Marine', $1, true) returning id`,
    [owner],
  )
  companyId = String(company!.id)
  await db.query(`insert into public.company_members (company_id, user_id, role, approved_at) values ($1, $2, 'owner', now())`, [companyId, owner])
}, 120_000)

afterAll(async () => {
  await db?.close()
})

describe('Active Jobs and the joining date', () => {
  let legacy: string

  it('counts only live jobs still taking applications, leaving out one whose joining date has passed', async () => {
    await jobWithDates({ applyUntil: isoDate(5), joiningFrom: isoDate(10) })
    await jobWithDates({})
    await jobWithDates({ applyUntil: isoDate(5), joiningFrom: isoDate(-1) })
    await jobWithDates({ applyUntil: isoDate(-1) })
    legacy = await jobWithDates({ joiningFrom: isoDate(-20), joiningUntil: isoDate(-3) })

    expect((await hiring().getDashboardMetrics(owner, companyId)).activeJobs).toBe(2)
    expect((await hiring().getManagedDashboardMetrics(owner)).activeJobs).toBe(2)
  })

  it('reopens an older job closed by its joining-until date once a new future joining date is saved', async () => {
    const repo = hiring()
    expect(await createJobsRepository({ query }).isAcceptingApplications(legacy)).toBe(false)
    const editable = (await repo.getManagedEditableJob(owner, legacy))!
    // As updateHiringJob saves it: a new joining date clears the old joining-until date.
    await repo.updateJob(owner, legacy, { ...editable, joiningFrom: isoDate(15), joiningUntil: null }, { expectedStatus: 'published', nextStatus: 'published' })

    const [row] = await db.query(`select to_char(joining_from, 'YYYY-MM-DD') as joining_from, joining_until from public.jobs where id = $1`, [legacy])
    expect(row).toEqual({ joining_from: isoDate(15), joining_until: null })
    expect(await createJobsRepository({ query }).isAcceptingApplications(legacy)).toBe(true)
    expect((await repo.getManagedDashboardMetrics(owner)).activeJobs).toBe(3)
  })
})
