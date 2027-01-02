import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs, { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { guardAction } from './guard-value.mjs'

// Founding Member, Lifetime (#898): migration 0118 in its own arm, released with its own database update and deploy.
const MIGRATION = 'infra/aws/database/migrations/0118_lifetime_plan.sql'
// The digest reviewed with 0118. The runner pins the same value and refuses any other content; a changed 0118 fails
// here first, so the pin is reviewed and changed together with the file.
const REVIEWED_SHA256 = 'da4a787af075157f3a8f022a346ac2ff30d40436f03cefeb9cadd39ef7145bc0'
const script = fs.readFileSync('scripts/aws/founding-member-migration.sh', 'utf8')
const guardText = fs.readFileSync('scripts/aws/founding-member-migration-action.txt', 'utf8')
const guard = guardAction(guardText)
const workflow = fs.readFileSync('.github/workflows/aws-founding-member-migration.yml', 'utf8')
const sql = fs.readFileSync(MIGRATION, 'utf8')

const norm = (text) => text.split(/\s+/).filter(Boolean).join(' ')
const statementsOf = (text) => text.split('-- statement-breakpoint')
  .map((part) => part.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n').trim())
  .filter(Boolean)

// The only statement that may relax a rule, word for word, approved with 0118 (its header names it). The runner's
// ALLOWED list holds exactly this statement and nothing else.
const APPROVED = [
  'alter table public.tax_invoices alter column order_id drop not null;',
]

// The guard file: read-only "plan" (or an owner-merged "migrate-once <sha>" arm).
assert.ok(['plan', 'migrate-once'].includes(guard))

// The file, exactly as reviewed.
assert.equal(createHash('sha256').update(fs.readFileSync(MIGRATION)).digest('hex'), REVIEWED_SHA256, '0118 matches the reviewed digest')
assert.ok(script.includes(`MIGRATION_SHA256="${REVIEWED_SHA256}"`), 'the runner pins the reviewed digest')
assert.match(script, /\[\[ "\$DIGEST" == "\$MIGRATION_SHA256" \]\] \|\| \{ echo ".*does not match the reviewed digest; refusing migration\." >&2; exit 1; \}/, 'the runner refuses another digest before anything runs')
assert.match(script, /\[\[ "\$digest" == "\$MIGRATION_SHA256" \]\] \|\| \{/, 'and again right before apply')
assert.ok(script.indexOf('[[ "$DIGEST" == "$MIGRATION_SHA256" ]]') < script.indexOf('CLUSTER_JSON='), 'the digest is checked before the cluster is read')

// One file only, watched by the workflow and applied by the runner.
assert.ok(script.includes(`MIGRATIONS=(\n  "${MIGRATION}"\n)`), 'the runner applies 0118 only')
assert.ok(workflow.includes(`      - ${MIGRATION}\n`), 'the workflow watches 0118')
assert.match(sql, /-- statement-breakpoint/, '0118 is split into statements')
assert.doesNotMatch(sql, /[^\x00-\x7f]/, '0118 is plain ASCII for the Data API')

// Every statement but the approved one is additive.
const statements = statementsOf(sql)
const seenApproved = []
for (const statement of statements) {
  const flat = norm(statement)
  if (APPROVED.includes(flat)) { seenApproved.push(flat); continue }
  assert.doesNotMatch(statement, /\bdrop\s+(table|column|type|schema|index|function|trigger|constraint)\b/i, `0118 drops nothing: ${flat.slice(0, 80)}`)
  assert.doesNotMatch(statement, /\bdrop\s+not\s+null\b/i, `0118 relaxes nothing else: ${flat.slice(0, 80)}`)
  assert.doesNotMatch(statement, /\bdrop\s+default\b/i, `0118 drops no default: ${flat.slice(0, 80)}`)
  assert.doesNotMatch(statement, /\btruncate\b/i, '0118 truncates nothing')
  assert.doesNotMatch(statement, /\bdelete\s+from\b/i, '0118 deletes no rows')
  assert.doesNotMatch(statement, /\bupdate\s+public\./i, `0118 rewrites no rows: ${flat.slice(0, 80)}`)
  assert.doesNotMatch(statement, /\balter\s+column\s+\w+\s+type\b/i, '0118 changes no column type')
  assert.doesNotMatch(statement, /\bconcurrently\b/i, '0118 is transaction-safe')
  assert.doesNotMatch(statement, /\bsecurity\s+definer\b/i, '0118 adds no SECURITY DEFINER function')
  assert.doesNotMatch(statement, /\b(grant|revoke)\b/i, '0118 changes no privileges (0066 default privileges cover its tables)')
}
assert.deepEqual(seenApproved, APPROVED, 'the approved statement is present exactly once, word for word')
// The statements as reviewed, by their opening words.
assert.deepEqual(statements.map((statement) => norm(statement).split(' ').slice(0, 7).join(' ')), [
  'create table if not exists public.lifetime_plan_orders (',
  'create unique index if not exists lifetime_plan_orders_provider_order_key',
  'create unique index if not exists lifetime_plan_orders_provider_payment_key',
  'create unique index if not exists lifetime_plan_orders_open_order_key',
  'create unique index if not exists lifetime_plan_orders_honoured_paid_key',
  'create index if not exists lifetime_plan_orders_seats_idx on',
  'create index if not exists lifetime_plan_orders_profile_idx on',
  'alter table public.tax_invoices add column if not',
  'alter table public.tax_invoices alter column order_id drop',
  'do $$ begin if not exists (',
  'do $$ begin if not exists (',
  'create table if not exists public.founding_member_badge_settings (',
])

// The runner allows exactly the approved statement and nothing else.
const allowedBlock = script.slice(script.indexOf('ALLOWED = {norm(s) for s in ['), script.indexOf(']}', script.indexOf('ALLOWED = {norm(s) for s in [')))
const allowedEntries = [...allowedBlock.matchAll(/^\s*"([^"]+)",$/gm)].map((m) => norm(m[1]))
assert.deepEqual(allowedEntries, APPROVED, 'the runner ALLOWED list is the approved statement only')
assert.match(script, /if seen\.get\(statement, 0\) != 1:\n\s+raise SystemExit/, 'the runner requires the approved statement exactly once')

// The runner's SQL guard, run for real against 0118 and against changed copies of it.
const guardPython = /validate_sql\(\) \{\n  python3 - "\$1" <<'PY'\n([\s\S]*?)\nPY\n\}/.exec(script)?.[1]
assert.ok(guardPython, 'the SQL guard is present')
const work = mkdtempSync(join(tmpdir(), 'founding-member-guard-'))
try {
  const runGuard = (text) => {
    const file = join(work, '0118_lifetime_plan.sql')
    writeFileSync(file, text)
    return spawnSync('python3', ['-', file], { input: guardPython, encoding: 'utf8' })
  }
  const ok = runGuard(sql)
  assert.equal(ok.status, 0, ok.stderr)
  assert.match(ok.stdout, new RegExp(`^FOUNDING_MEMBER_MIGRATION_SQL_GUARD=ADDITIVE_PLUS_APPROVED file=\\S+ statements=${sql.split(/^\s*-- statement-breakpoint\s*$/m).filter((part) => part.trim()).length} approved=1$`, 'm'))
  const breakpoint = '\n-- statement-breakpoint\n'
  const refused = {
    'another drop not null': sql + breakpoint + 'alter table public.tax_invoices alter column invoice_number drop not null;\n',
    'the approved statement twice': sql + breakpoint + 'alter table public.tax_invoices alter column order_id drop not null;\n',
    'the approved statement on another table': sql.replace('alter table public.tax_invoices alter column order_id drop not null;', 'alter table public.learning_orders alter column order_id drop not null;'),
    'the approved statement missing': sql.replace(/-- statement-breakpoint\nalter table public\.tax_invoices alter column order_id drop not null;\n/, ''),
    'a dropped constraint': sql + breakpoint + 'alter table public.tax_invoices drop constraint tax_invoices_one_order_check;\n',
    'a dropped table': sql + breakpoint + 'drop table public.founding_member_badge_settings;\n',
    'a dropped default': sql + breakpoint + 'alter table public.account_subscriptions alter column status drop default;\n',
    'a rewrite': sql + breakpoint + "update public.account_subscriptions set billing_provider = 'lifetime';\n",
    'a delete': sql + breakpoint + 'delete from public.tax_invoices;\n',
    'a truncate': sql + breakpoint + 'truncate public.tax_invoices;\n',
    'a type change': sql + breakpoint + 'alter table public.tax_invoices alter column order_id type text;\n',
    'a grant': sql + breakpoint + 'grant all on public.lifetime_plan_orders to public;\n',
    'a concurrent index': sql + breakpoint + 'create index concurrently if not exists x_idx on public.tax_invoices (order_id);\n',
    'security definer': sql + breakpoint + 'create function public.x() returns int language sql security definer as $$ select 1 $$;\n',
    'a missing semicolon': sql + breakpoint + 'create index if not exists x_idx on public.tax_invoices (order_id)\n',
  }
  assert.notEqual(refused['the approved statement missing'], sql, 'the approved statement was removed for that case')
  for (const [name, text] of Object.entries(refused)) {
    const result = runGuard(text)
    assert.notEqual(result.status, 0, `the SQL guard refuses ${name}`)
    assert.doesNotMatch(result.stdout, /SQL_GUARD=/, `no guard pass line for ${name}`)
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}

// Safety rails copied from the January runner.
assert.match(script, /310356785722/)
assert.match(script, /"\$\{FOUNDING_MEMBER_MIGRATION_EXPECTED_SHA:-\}" =~ \^\[0-9a-f\]\{40\}\$/)
for (const name of readdirSync(new URL('./', import.meta.url)).filter((n) => n.endsWith('.sh'))) {
  const source = readFileSync(new URL(`./${name}`, import.meta.url), 'utf8')
  for (const m of source.matchAll(/\[([^[\]]*)\]\{40\}/g)) assert.equal(m[1], '0-9a-f', `${name}: ${m[0]}`)
}
assert.match(script, /plan\|migrate-once/)
assert.match(script, /begin-transaction/)
assert.match(script, /commit-transaction/)
assert.match(script, /rollback-transaction/)
assert.match(script, /pg_advisory_xact_lock\(hashtext\('sea-n-shore-founding-member-\$name'\)::bigint\)/)
assert.match(script, /sea_n_shore_applied_migrations/)
assert.match(script, /git diff --quiet HEAD -- "\$\{MIGRATIONS\[@\]\}" "\$0" "\$ACTION_FILE"/)
// 0118 validates a check on account_subscriptions (read by every plan check): lock waits are capped in the preview and
// the apply, so members never queue behind the run for long.
assert.match(script, /^LOCK_TIMEOUT='2s'$/m)
assert.equal(script.match(/SET LOCAL lock_timeout = '\$LOCK_TIMEOUT'/g)?.length, 2, 'lock_timeout in the preview and the apply')
assert.ok(script.indexOf('SET LOCAL lock_timeout') < script.indexOf('for encoded in "${PREVIEW_B64[@]}"'), 'set before the preview statements')
assert.ok(script.lastIndexOf('SET LOCAL lock_timeout') < script.indexOf('for encoded in "${STATEMENT_B64[@]}"'), 'set before the apply statements')
assert.doesNotMatch(script, /CONCURRENT_INDEX_MIGRATIONS|--continue-after-timeout|DROP INDEX/, 'no concurrent-index step (0118 builds no index concurrently)')

// Prerequisites: 0076 in the ledger, the tables 0118 builds on and the app role in the catalog, before anything runs.
assert.match(script, /for prerequisite in 0076_gst_invoices_payout_tax; do\n\s+already_applied "\$prerequisite" \|\| \{ echo "Migration \$prerequisite is not applied yet; refusing migration\." >&2; exit 1; \}/)
assert.ok(script.includes("to_regclass('public.profiles'), to_regclass('public.account_subscriptions'), to_regclass('public.tax_invoices')"), 'the tables checked')
for (const [name, count] of [['PREREQUISITE_TABLES', 3], ['PREREQUISITE_ORDER_COLUMN', 1], ['APP_ROLE', 1]]) {
  assert.ok(script.includes(`[[ "$${name}" == "${count}" ]]`), `${name} is checked before anything runs`)
}
assert.ok(script.indexOf('[[ "$APP_ROLE" == "1" ]]') < script.indexOf('PENDING=()'), 'prerequisites are checked before anything runs')

// Sizing: counts only, read before any preview or apply, and it refuses when a check 0118 adds could not hold.
assert.match(script, /SIZING_INVOICES="\$\(read_count "SELECT count\(\*\)::bigint FROM public\.tax_invoices"\)"/)
assert.match(script, /SIZING_INVOICES_WITHOUT_ORDER="\$\(read_count "SELECT count\(\*\)::bigint FROM public\.tax_invoices WHERE order_id IS NULL"\)"/)
assert.match(script, /SIZING_LIFETIME_ROWS="\$\(read_count "SELECT count\(\*\)::bigint FROM public\.account_subscriptions WHERE billing_provider = 'lifetime'"\)"/)
assert.ok(script.includes('[[ "$SIZING_INVOICES_WITHOUT_ORDER" == "0" ]] ||'), 'refuses when an invoice has no order')
assert.ok(script.includes('[[ "$SIZING_LIFETIME_ROWS" == "0" ]] ||'), "refuses when a 'lifetime' row exists already")
assert.ok(script.indexOf('FOUNDING_MEMBER_MIGRATION_SIZING') < script.indexOf('if [[ "$ACTION" == "plan" ]]; then'), 'sizing before the preview')

// After apply: every object 0118 adds, checked in the catalog only, never member rows.
const afterApply = script.slice(script.indexOf('# Checks after apply'), script.indexOf('echo "FOUNDING_MEMBER_MIGRATION_APPLY_VERIFIED=true"'))
const checkNames = ['LIFETIME_TABLE', 'LIFETIME_INDEXES', 'LIFETIME_UNIQUE', 'LIFETIME_PARTIAL', 'LIFETIME_CHECKS', 'LIFETIME_APP_ACCESS',
  'TAX_LIFETIME_COLUMN', 'TAX_LIFETIME_UNIQUE', 'TAX_LIFETIME_REFERENCE', 'TAX_ORDER_NULLABLE', 'TAX_ONE_ORDER_CHECK',
  'SUBSCRIPTION_LIFETIME_CHECK', 'BADGE_TABLE', 'BADGE_COLUMNS', 'BADGE_KEY', 'BADGE_APP_ACCESS']
const expected = { LIFETIME_INDEXES: 7, LIFETIME_UNIQUE: 4, LIFETIME_PARTIAL: 3, LIFETIME_CHECKS: 24, BADGE_COLUMNS: 3, BADGE_KEY: 2 }
for (const name of checkNames) {
  assert.match(afterApply, new RegExp(`\\[\\[ "\\$${name}" == "${expected[name] ?? 1}" \\]\\] \\|\\| \\{ echo "[^"]+" >&2; exit 1; \\}`), `${name} is checked after apply`)
  assert.match(afterApply, new RegExp(`echo "FOUNDING_MEMBER_MIGRATION_SCHEMA [^"]*\\b${name.toLowerCase()}=\\$${name}\\b`), `${name} is reported on a SCHEMA line`)
}
for (const query of afterApply.matchAll(/read_count "([^"]+)"/g)) {
  assert.match(query[1], /\bFROM (pg_roles|pg_class|pg_index|pg_attribute|pg_constraint)\b/, `after-apply check reads the catalog only: ${query[1].slice(0, 60)}`)
  assert.doesNotMatch(query[1], /FROM public\./, 'no after-apply check reads a member table')
}
// The check counts follow 0118: 24 named checks on lifetime_plan_orders, six named indexes (four unique, three partial).
const lifetimeTable = statements[0]
assert.equal(lifetimeTable.match(/constraint lifetime_plan_orders_\w+_check check/g)?.length, expected.LIFETIME_CHECKS)
const indexNames = statements.slice(1, 7).map((statement) => /index if not exists (\w+)/.exec(statement)[1])
for (const index of [...indexNames, 'lifetime_plan_orders_pkey']) assert.ok(afterApply.includes(`to_regclass('public.${index}')`), `${index} is checked`)
assert.equal(indexNames.length + 1, expected.LIFETIME_INDEXES)
assert.equal(statements.slice(1, 7).filter((statement) => /^create unique index/.test(statement)).length, expected.LIFETIME_UNIQUE)
assert.equal(statements.slice(1, 7).filter((statement) => /\bwhere\b/.test(statement)).length, expected.LIFETIME_PARTIAL)
assert.ok(afterApply.includes("conname = 'tax_invoices_one_order_check'") && statements.join('\n').includes('constraint tax_invoices_one_order_check check ((order_id is null) <> (lifetime_order_id is null))'))
assert.ok(afterApply.includes("conname = 'account_subscriptions_lifetime_check'") && statements.join('\n').includes('constraint account_subscriptions_lifetime_check check ('))
assert.ok(afterApply.includes("attname = 'order_id' AND NOT attisdropped AND NOT attnotnull"), 'order_id is nullable after apply')
assert.ok(afterApply.includes("confdeltype = 'r'") && /lifetime_order_id uuid unique references public\.lifetime_plan_orders\(id\) on delete restrict/.test(sql))
assert.ok(afterApply.includes("confdeltype = 'c'") && /profile_id uuid primary key references public\.profiles\(id\) on delete cascade/.test(sql))

assert.match(script, /bash scripts\/aws\/branch-head\.sh refs\/heads\/feat\/aws-native-phase-0-1/)
assert.ok(script.indexOf('bash scripts/aws/branch-head.sh') > script.indexOf('echo "FOUNDING_MEMBER_MIGRATION_PLAN_ONLY_NO_APPLY"'), 'the branch-head check guards the apply')

// A plan run previews in a transaction it always rolls back, and never commits or writes the ledger.
const plan = script.slice(script.indexOf('if [[ "$ACTION" == "plan" ]]; then'), script.indexOf('echo "FOUNDING_MEMBER_MIGRATION_PLAN_ONLY_NO_APPLY"'))
assert.ok(plan.length > 0, 'the plan preview is present')
assert.match(plan, /rollback_transaction "\$PREVIEW_TX"/)
assert.doesNotMatch(plan, /commit-transaction|sea_n_shore_applied_migrations/, 'the preview never commits')

// Evidence: each path prints its own last line, and the workflow requires only that line for the run's action.
const lastEcho = (text) => [...text.matchAll(/^\s*echo "(FOUNDING_MEMBER_MIGRATION_[A-Z_]+(?:=true)?)"$/gm)].at(-1)?.[1]
const nothingPending = script.slice(script.indexOf('if [[ "${#PENDING[@]}" -eq 0 ]]; then'), script.indexOf('if [[ "$ACTION" == "plan" ]]; then'))
assert.equal(lastEcho(nothingPending.slice(0, nothingPending.indexOf('fi\n'))), 'FOUNDING_MEMBER_MIGRATION_ALREADY_APPLIED=true')
assert.equal(lastEcho(script.slice(0, script.indexOf('[[ "$(bash scripts/aws/branch-head.sh'))), 'FOUNDING_MEMBER_MIGRATION_PLAN_ONLY_NO_APPLY')
assert.equal(lastEcho(script), 'FOUNDING_MEMBER_MIGRATION_APPLY_VERIFIED=true')
for (const line of ['SQL_GUARD=', 'SHA256 ', 'PENDING ', 'PREVIEW statements=', 'PLAN_VERIFIED=true', 'SIZING ', 'SCHEMA ']) {
  assert.ok(script.includes(`FOUNDING_MEMBER_MIGRATION_${line}`), `the runner reports ${line.trim()}`)
}
const evidence = workflow.slice(workflow.indexOf('# evidence:begin'), workflow.indexOf('# evidence:end'))
  .split('\n').filter((line) => !line.trim().startsWith('#')).join('\n')
assert.match(evidence, /grep -q "\$EVIDENCE"/, 'the evidence check is present')
assert.doesNotMatch(evidence, /PLAN_VERIFIED/, 'the evidence check never requires the plan-only PLAN_VERIFIED line')
assert.match(evidence, /\^FOUNDING_MEMBER_MIGRATION_PLAN_ONLY_NO_APPLY\$/)
assert.match(evidence, /\^FOUNDING_MEMBER_MIGRATION_APPLY_VERIFIED=true\$/)
assert.match(evidence, /\^FOUNDING_MEMBER_MIGRATION_ALREADY_APPLIED=true\$/)

// The workflow: the same gates as the January runner, its own names, and nothing of the January runner.
assert.match(workflow, /^name: AWS Founding Member Migration$/m)
assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
assert.match(workflow, /Guard migration against a moved branch/)
assert.match(workflow, /environment:\s*staging/)
assert.match(workflow, /environment: staging-apply/)
assert.match(workflow, /bash scripts\/aws\/arm-commit-guard\.sh/)
assert.match(workflow, /GUARD_FILE: scripts\/aws\/founding-member-migration-action\.txt/)
assert.match(workflow, /FOUNDING_MEMBER_MIGRATION_EXPECTED_SHA/)
assert.match(workflow, /FOUNDING_MEMBER_MIGRATION_ACTION/)
assert.match(workflow, /I_APPROVE_FOUNDING_MEMBER_STAGING_MIGRATION/)
assert.match(workflow, /bash scripts\/aws\/founding-member-migration\.sh/)
assert.match(workflow, /node scripts\/aws\/founding-member-migration\.test\.mjs/)
assert.match(workflow, /group: sea-n-shore-founding-member-migration/)
assert.match(workflow, /trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM/)
assert.match(workflow, /RUNNER_FILES: "infra\/aws\/database\/migrations\/0118_lifetime_plan\.sql scripts\/aws\/founding-member-migration\.sh scripts\/aws\/founding-member-migration\.test\.mjs"/)
assert.doesNotMatch(workflow, /january/i, 'the workflow never runs the January runner')
assert.doesNotMatch(script, /january-migration-action|JANUARY_MIGRATION_/, 'the runner shares no guard or evidence line with the January runner')

console.log('FOUNDING_MEMBER_MIGRATION_CONTRACT_VERIFIED=true')
