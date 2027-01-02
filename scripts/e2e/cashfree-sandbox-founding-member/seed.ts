// Founding Member sandbox E2E: applies every Aurora migration (0118 included) to the throwaway Postgres on the CI runner,
// adds one fixture member and switches the Founding Member plan ON in that database only (10 places, last date 31 March
// 2027, 11:59 PM India time, as the owner set it). Fixture names only; no member data. Never run against a real
// database: it refuses any host but 127.0.0.1 / localhost.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'
import { createProfile } from '../../../src/features/learning/learning-test-fixtures'

const host = process.env.AURORA_HOST ?? ''
if (!['127.0.0.1', 'localhost'].includes(host)) throw new Error('The sandbox seed only runs against the local runner database.')

// The switch, the places and the last date, exactly as the owner set them; ON only in this throwaway database.
export const SANDBOX_FOUNDING_SETTING = { enabled: true, seatLimit: 10, endsAt: '2027-03-31T18:29:00.000Z' }

const client = new pg.Client({
  host,
  port: Number(process.env.AURORA_PORT ?? 5432),
  database: process.env.AURORA_DATABASE,
  user: process.env.AURORA_USER,
  password: process.env.AURORA_PASSWORD,
})
const query = async (text: string, values?: readonly unknown[]) => (await client.query(text, values ? [...values] : undefined)).rows

async function migrate() {
  const directory = join(process.cwd(), 'infra/aws/database/migrations')
  if (!existsSync(join(directory, '0118_lifetime_plan.sql'))) throw new Error('This app copy has no migration 0118: it is not a Founding Member build.')
  await query(`
    do $$ begin create role sns_cluster_admin; exception when duplicate_object then null; end $$;
    create table if not exists public.sea_n_shore_applied_migrations (name text primary key, applied_at timestamptz not null default now());
  `)
  const files = readdirSync(directory).filter((file) => file.endsWith('.sql')).sort()
  for (const file of files) {
    for (const statement of readFileSync(join(directory, file), 'utf8').split('-- statement-breakpoint')) {
      if (!statement.trim()) continue
      try {
        await query(statement)
      } catch (error) {
        throw new Error(`Migration ${file} failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  console.log(`SANDBOX_MIGRATIONS_APPLIED=${files.length}`)
}

async function seed() {
  const email = process.env.E2E_MEMBER_EMAIL!.toLowerCase()
  const sub = process.env.E2E_MEMBER_SUB!
  if (!email.endsWith('@example.com')) throw new Error('The fixture member must use an example.com address.')
  const member = await createProfile(query, 'Sandbox Founder')
  // A completed profile (so sign-in lands on /home, not onboarding).
  await query(
    `update public.profiles set profile_type = 'maritime_professional', slug = 'sandbox-founder', headline = 'Sandbox Founding Member buyer',
       summary = 'A fixture member used only by the Founding Member sandbox test.', onboarding_completed_at = now() where id = $1`,
    [member],
  )
  await query(
    `insert into public.identity_accounts (profile_id, provider, provider_subject, email, email_verified) values ($1, 'cognito', $2, $3, true)`,
    [member, sub, email],
  )
  // Cashfree needs a mobile number on every order; a fixed test number skips the phone step.
  await query(`insert into public.payment_customer_contacts (profile_id, phone) values ($1, '+919000000001')`, [member])
  // The switch ON, in this runner's throwaway database only.
  await query(
    `insert into public.site_settings (key, value) values ('founding_member_plan', $1::jsonb)
     on conflict (key) do update set value = excluded.value`,
    [JSON.stringify(SANDBOX_FOUNDING_SETTING)],
  )
  writeFileSync(process.env.SANDBOX_FIXTURES_PATH ?? '/tmp/fm-sandbox-fixtures.json', JSON.stringify({ memberId: member, memberSlug: 'sandbox-founder' }))
  console.log(`SANDBOX_FIXTURES_READY member=1 founding_member_plan=on places=${SANDBOX_FOUNDING_SETTING.seatLimit} ends_at=${SANDBOX_FOUNDING_SETTING.endsAt}`)
}

async function main() {
  await client.connect()
  try {
    await migrate()
    await seed()
  } finally {
    await client.end()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
