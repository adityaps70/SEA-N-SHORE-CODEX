import assert from 'node:assert/strict'
import fs, { readdirSync, readFileSync } from 'node:fs'
import { guardAction } from './guard-value.mjs'

const migrations = [
  '0121_trial_terms',
]
// Files that each hold exactly one CREATE INDEX CONCURRENTLY, run outside a transaction by the concurrent-index step.
const concurrentIndexes = [

]
const CONCURRENT_SHAPE = /^create index concurrently if not exists [a-z_][a-z0-9_]{0,62} on public\.[a-z_][a-z0-9_]* (using btree )?\([^;]+\)( where [^;]+)?;$/i
const script = fs.readFileSync('scripts/aws/trial-terms-migration.sh', 'utf8')
const guard = guardAction(fs.readFileSync('scripts/aws/trial-terms-migration-action.txt', 'utf8'))
const workflow = fs.readFileSync('.github/workflows/aws-trial-terms-migration.yml', 'utf8')

const norm = (text) => text.split(/\s+/).filter(Boolean).join(' ')
const statementsOf = (sql) => sql.split('-- statement-breakpoint')
  .map((part) => part.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n').trim())
  .filter(Boolean)

// The only statements that may relax a rule or rewrite rows, word for word, each approved by the owner. The runner's
// ALLOWED list holds the same statements.
const APPROVED = [
  // None: 0121 only adds three columns, a check constraint and a partial unique index.
]

assert.ok(['plan', 'migrate-once'].includes(guard))
const seenApproved = new Set()
for (const name of migrations) {
  const path = `infra/aws/database/migrations/${name}.sql`
  const sql = fs.readFileSync(path, 'utf8')
  assert.ok(script.includes(path), `script applies ${name}`)
  assert.ok(workflow.includes(path), `workflow watches ${name}`)
  assert.match(sql, /-- statement-breakpoint/, `${name} is split into statements`)
  if (concurrentIndexes.includes(name)) {
    const statements = statementsOf(sql)
    assert.equal(statements.length, 1, `${name} holds exactly one statement`)
    assert.match(norm(statements[0]), CONCURRENT_SHAPE, `${name} is one CREATE INDEX CONCURRENTLY IF NOT EXISTS on public`)
    assert.doesNotMatch(statements[0], /\b(drop|truncate|delete|update|alter|grant|revoke|unique)\b/i, `${name} only builds an index`)
    assert.ok(script.slice(script.indexOf('CONCURRENT_INDEX_MIGRATIONS=('), script.indexOf('is_concurrent_index()')).includes(`"${path}"`), `${name} runs in the concurrent-index step`)
    continue
  }
  for (const statement of statementsOf(sql)) {
    const flat = norm(statement)
    if (APPROVED.includes(flat)) { seenApproved.add(flat); continue }
    assert.doesNotMatch(statement, /\bdrop\s+(table|column|type|schema|index|function|trigger|constraint)\b/i, `${name} drops nothing: ${flat.slice(0, 80)}`)
    assert.doesNotMatch(statement, /\bdrop\s+not\s+null\b/i, `${name} relaxes nothing: ${flat.slice(0, 80)}`)
    assert.doesNotMatch(statement, /\btruncate\b/i, `${name} truncates nothing`)
    assert.doesNotMatch(statement, /\bdelete\s+from\b/i, `${name} deletes no rows`)
    assert.doesNotMatch(statement, /\bupdate\s+public\./i, `${name} rewrites no rows: ${flat.slice(0, 80)}`)
    assert.doesNotMatch(statement, /\balter\s+column\s+\w+\s+type\b/i, `${name} changes no column type`)
    assert.doesNotMatch(statement, /\bconcurrently\b/i, `${name} is transaction-safe`)
    assert.doesNotMatch(statement, /\bsecurity\s+definer\b/i, `${name} adds no SECURITY DEFINER function`)
  }
}
assert.equal(seenApproved.size, APPROVED.length, 'every approved statement is present exactly as reviewed')
for (const statement of APPROVED) assert.ok(norm(script).includes(statement), `the runner allows: ${statement.slice(0, 60)}`)
// Files must be applied in numeric order.
const order = migrations.map((name) => script.indexOf(name))
assert.deepEqual([...order].sort((a, b) => a - b), order)

assert.match(script, /310356785722/)
assert.match(script, /"\$\{TRIAL_TERMS_MIGRATION_EXPECTED_SHA:-\}" =~ \^\[0-9a-f\]\{40\}\$/)
for (const name of readdirSync(new URL('./', import.meta.url)).filter((n) => n.endsWith('.sh'))) {
  const source = readFileSync(new URL(`./${name}`, import.meta.url), 'utf8')
  for (const m of source.matchAll(/\[([^[\]]*)\]\{40\}/g)) assert.equal(m[1], '0-9a-f', `${name}: ${m[0]}`)
}
assert.match(script, /plan\|migrate-once/)
assert.match(script, /begin-transaction/)
assert.match(script, /commit-transaction/)
assert.match(script, /rollback-transaction/)
assert.match(script, /pg_advisory_xact_lock/)
assert.match(script, /sea_n_shore_applied_migrations/)
assert.match(script, /already_applied 0119_setup_email_sent/, 'the trial terms columns follow 0119_setup_email_sent')
// Every file is previewed by a plan run (none adds an enum value a later one uses).
for (const name of migrations) {
  assert.ok(script.slice(script.indexOf('PREVIEW_MIGRATIONS=('), script.indexOf('CONCURRENT_INDEX_MIGRATIONS=(')).includes(`"infra/aws/database/migrations/${name}.sql"`), `${name} is previewed`)
}
// After apply: the three columns, both checks and the unique index exist, checked in the catalog (never member rows).
for (const name of ['TERMS_COLUMN', 'CHECKOUT_COLUMN', 'CHECKOUT_INDEX', 'TRIAL_UNTIL_COLUMN']) {
  assert.ok(script.includes(`[[ "$${name}" == "1" ]]`), `${name} is checked after apply`)
}
assert.ok(script.includes('[[ "$TRIAL_CONSTRAINTS" == "2" ]]'), 'both terms checks are checked after apply')
assert.ok(script.includes("column_name = 'terms' AND data_type = 'text' AND is_nullable = 'NO' AND column_default LIKE '%no_payment%'"))
assert.ok(script.includes("conname IN ('plan_trials_terms_check', 'plan_trials_terms_checkout_check') AND contype = 'c' AND convalidated"))
assert.ok(script.includes("table_name = 'subscription_checkouts' AND column_name = 'trial_until' AND data_type = 'timestamp with time zone' AND is_nullable = 'YES' AND column_default IS NULL"))

// Owner (10 Dec): every existing trial keeps its terms ('no_payment', through the column default, no UPDATE); an
// auto-pay trial is 'mandate' with the checkout whose mandate started it. Nothing dropped, no row rewritten.
const sql = fs.readFileSync('infra/aws/database/migrations/0121_trial_terms.sql', 'utf8')
assert.deepEqual(statementsOf(sql).map(norm), [
  "alter table public.plan_trials add column if not exists terms text not null default 'no_payment' constraint plan_trials_terms_check check (terms in ('no_payment', 'mandate'));",
  'alter table public.plan_trials add column if not exists checkout_id uuid references public.subscription_checkouts(id);',
  "do $$ begin if not exists ( select 1 from pg_constraint where conname = 'plan_trials_terms_checkout_check' and conrelid = 'public.plan_trials'::regclass ) then alter table public.plan_trials add constraint plan_trials_terms_checkout_check check ( (terms = 'no_payment' and checkout_id is null) or (terms = 'mandate' and checkout_id is not null) ); end if; end $$;",
  'create unique index if not exists plan_trials_checkout_id_key on public.plan_trials (checkout_id) where checkout_id is not null;',
  'alter table public.subscription_checkouts add column if not exists trial_until timestamptz;',
])
assert.doesNotMatch(statementsOf(sql).join('\n'), /\bupdate\b|\bdelete\b|\bdrop\s+(table|column|constraint|index|not\s+null)\b/i, '0121 rewrites and drops nothing')
assert.doesNotMatch(sql, /[^\x00-\x7f]/, '0121 is plain ASCII for the Data API')

assert.match(script, /bash scripts\/aws\/branch-head\.sh refs\/heads\/feat\/aws-native-phase-0-1/)

// The concurrent-index step: outside a transaction, the catalog is the evidence, an INVALID index is dropped (only
// ever that index, by name) and fails the run, and the ledger row is written only for a valid, ready index.
const concurrentStep = script.slice(script.indexOf('apply_concurrent_index_file() {'), script.indexOf('for migration in "${PENDING[@]}"; do\n  if is_concurrent_index'))
assert.ok(concurrentStep.length > 0, 'the concurrent-index step is present')
assert.doesNotMatch(concurrentStep, /--transaction-id|begin_transaction/, 'the concurrent index runs outside a transaction')
assert.match(concurrentStep, /data_api --continue-after-timeout --sql "\$sql"/)
assert.match(concurrentStep, /pg_stat_progress_create_index WHERE relid = to_regclass\('public\.\$table'\)/)
assert.match(script, /WHEN i\.indisvalid AND i\.indisready THEN 'valid' ELSE 'invalid' END FROM pg_index i WHERE i\.indexrelid = to_regclass\('public\.\$1'\)/)
assert.deepEqual([...script.matchAll(/DROP INDEX[^"]*/g)].map((m) => m[0]), ['DROP INDEX CONCURRENTLY IF EXISTS public.$index', 'DROP INDEX CONCURRENTLY IF EXISTS public.$index'], 'only the step drops, and only its own index')
assert.ok(concurrentStep.indexOf('valid) ;;') < concurrentStep.indexOf('INSERT INTO public.sea_n_shore_applied_migrations'), 'the ledger row follows a valid index')
assert.match(concurrentStep, /invalid\)\n\s+data_api --sql "DROP INDEX CONCURRENTLY IF EXISTS public\.\$index" >\/dev\/null\n[^\n]*\n[^\n]*\n\s+exit 1 ;;/)

// A plan run previews in a transaction it always rolls back, and never commits or writes the ledger.
const plan = script.slice(script.indexOf('if [[ "$ACTION" == "plan" ]]; then'), script.indexOf('echo "TRIAL_TERMS_MIGRATION_PLAN_ONLY_NO_APPLY"'))
assert.ok(plan.length > 0, 'the plan preview is present')
assert.match(plan, /rollback_transaction "\$PREVIEW_TX"/)
assert.doesNotMatch(plan, /commit-transaction|sea_n_shore_applied_migrations/, 'the preview never commits')

// Evidence: each path prints its own last line, and the workflow requires only that line for the run's action.
const lastEcho = (text) => [...text.matchAll(/^\s*echo "(TRIAL_TERMS_MIGRATION_[A-Z_]+(?:=true)?)"$/gm)].at(-1)?.[1]
const nothingPending = script.slice(script.indexOf('if [[ "${#PENDING[@]}" -eq 0 ]]; then'), script.indexOf('if [[ "$ACTION" == "plan" ]]; then'))
assert.equal(lastEcho(nothingPending), 'TRIAL_TERMS_MIGRATION_ALREADY_APPLIED=true')
assert.equal(lastEcho(script.slice(0, script.indexOf('[[ "$(bash scripts/aws/branch-head.sh'))), 'TRIAL_TERMS_MIGRATION_PLAN_ONLY_NO_APPLY')
assert.equal(lastEcho(script), 'TRIAL_TERMS_MIGRATION_APPLY_VERIFIED=true')
const evidence = workflow.slice(workflow.indexOf('# evidence:begin'), workflow.indexOf('# evidence:end'))
  .split('\n').filter((line) => !line.trim().startsWith('#')).join('\n')
assert.match(evidence, /grep -q "\$EVIDENCE"/, 'the evidence check is present')
assert.doesNotMatch(evidence, /PLAN_VERIFIED/, 'the evidence check never requires the plan-only PLAN_VERIFIED line')
assert.match(evidence, /\^TRIAL_TERMS_MIGRATION_PLAN_ONLY_NO_APPLY\$/)
assert.match(evidence, /\^TRIAL_TERMS_MIGRATION_APPLY_VERIFIED=true\$/)
assert.match(evidence, /\^TRIAL_TERMS_MIGRATION_ALREADY_APPLIED=true\$/)

assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
assert.match(workflow, /Guard migration against a moved branch/)
assert.match(workflow, /environment:\s*staging/)
assert.match(workflow, /environment: staging-apply/)
assert.match(workflow, /bash scripts\/aws\/arm-commit-guard\.sh/)
assert.match(workflow, /TRIAL_TERMS_MIGRATION_EXPECTED_SHA/)
assert.match(workflow, /TRIAL_TERMS_MIGRATION_ACTION/)
assert.match(workflow, /I_APPROVE_TRIAL_TERMS_STAGING_MIGRATION/)
assert.match(workflow, /bash scripts\/aws\/trial-terms-migration\.sh/)
assert.match(workflow, /trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM/)

console.log('TRIAL_TERMS_MIGRATION_CONTRACT_VERIFIED=true')
