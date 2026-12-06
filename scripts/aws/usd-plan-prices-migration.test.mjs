import assert from 'node:assert/strict'
import fs, { readdirSync, readFileSync } from 'node:fs'
import { guardAction } from './guard-value.mjs'

const migrations = [
  '0117_usd_plan_prices',
]
// Files that each hold exactly one CREATE INDEX CONCURRENTLY, run outside a transaction by the concurrent-index step.
const concurrentIndexes = [

]
const CONCURRENT_SHAPE = /^create index concurrently if not exists [a-z_][a-z0-9_]{0,62} on public\.[a-z_][a-z0-9_]* (using btree )?\([^;]+\)( where [^;]+)?;$/i
const script = fs.readFileSync('scripts/aws/usd-plan-prices-migration.sh', 'utf8')
const guard = guardAction(fs.readFileSync('scripts/aws/usd-plan-prices-migration-action.txt', 'utf8'))
const workflow = fs.readFileSync('.github/workflows/aws-usd-plan-prices-migration.yml', 'utf8')

const norm = (text) => text.split(/\s+/).filter(Boolean).join(' ')
const statementsOf = (sql) => sql.split('-- statement-breakpoint')
  .map((part) => part.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n').trim())
  .filter(Boolean)

// The only statements that may relax a rule or rewrite rows, word for word, each approved by the owner. The runner's
// ALLOWED list holds the same statements.
const APPROVED = [
  // Owner, 6 Dec: USD prices for members outside India. The old one-active-price-per-plan-and-interval index is
  // replaced by one per plan, interval and currency (created first); each currency check keeps INR and adds USD.
  "drop index if exists public.plan_prices_active_uq;",
  "alter table public.plan_prices drop constraint if exists plan_prices_currency_check, add constraint plan_prices_currency_check check (currency = 'INR' or (currency = 'USD' and not admin_only));",
  "alter table public.subscription_checkouts drop constraint if exists subscription_checkouts_currency_check, add constraint subscription_checkouts_currency_check check (currency in ('INR', 'USD'));",
  "alter table public.subscription_payments drop constraint if exists subscription_payments_currency_check, add constraint subscription_payments_currency_check check (currency in ('INR', 'USD'));",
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
assert.match(script, /"\$\{USD_PLAN_PRICES_MIGRATION_EXPECTED_SHA:-\}" =~ \^\[0-9a-f\]\{40\}\$/)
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
assert.match(script, /already_applied 0116_organization_closure/, 'USD plan prices follow 0116_organization_closure')
// Every file is previewed by a plan run (none adds an enum value a later one uses).
for (const name of migrations) {
  assert.ok(script.slice(script.indexOf('PREVIEW_MIGRATIONS=('), script.indexOf('CONCURRENT_INDEX_MIGRATIONS=(')).includes(`"infra/aws/database/migrations/${name}.sql"`), `${name} is previewed`)
}
// After apply: the new index is valid, the old one is gone and all three currency checks allow USD (catalog only).
assert.match(script, /index_state plan_prices_active_currency_uq\)" == "valid"/)
assert.match(script, /index_state plan_prices_active_uq\)" == "absent"/)
assert.match(script, /\[\[ "\$CURRENCY_CHECKS" == "3" \]\]/)

// Owner (6 Dec): no row is written or rewritten, nothing else is dropped, and USD prices are never seeded.
const sql = fs.readFileSync('infra/aws/database/migrations/0117_usd_plan_prices.sql', 'utf8')
const statements = statementsOf(sql)
assert.match(norm(statements[0]), /^create unique index if not exists plan_prices_active_currency_uq on public\.plan_prices \(plan_code, billing_interval, currency\) where active;$/, 'the new unique index comes first')
assert.equal(norm(statements[1]), APPROVED[0], 'the old index is dropped only after the new one exists')
assert.doesNotMatch(statements.filter((statement) => !APPROVED.includes(norm(statement))).join('\n'), /\bupdate\b|\bdelete\b|\bdrop\b|\binsert\b/i, '0117 writes, rewrites and drops nothing else')
assert.equal(statements.filter((statement) => APPROVED.includes(norm(statement))).length, 4, 'exactly the four approved statements')
assert.doesNotMatch(sql, /[^\x00-\x7f]/, '0117 is plain ASCII for the Data API')
for (const statement of APPROVED.slice(1)) assert.match(statement, /'INR'/, 'every currency check still allows INR')
assert.match(APPROVED[1], /\(currency = 'USD' and not admin_only\)/, 'an admin-only test price stays INR')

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
const plan = script.slice(script.indexOf('if [[ "$ACTION" == "plan" ]]; then'), script.indexOf('echo "USD_PLAN_PRICES_MIGRATION_PLAN_ONLY_NO_APPLY"'))
assert.ok(plan.length > 0, 'the plan preview is present')
assert.match(plan, /rollback_transaction "\$PREVIEW_TX"/)
assert.doesNotMatch(plan, /commit-transaction|sea_n_shore_applied_migrations/, 'the preview never commits')

// Evidence: each path prints its own last line, and the workflow requires only that line for the run's action.
const lastEcho = (text) => [...text.matchAll(/^\s*echo "(USD_PLAN_PRICES_MIGRATION_[A-Z_]+(?:=true)?)"$/gm)].at(-1)?.[1]
const nothingPending = script.slice(script.indexOf('if [[ "${#PENDING[@]}" -eq 0 ]]; then'), script.indexOf('if [[ "$ACTION" == "plan" ]]; then'))
assert.equal(lastEcho(nothingPending), 'USD_PLAN_PRICES_MIGRATION_ALREADY_APPLIED=true')
assert.equal(lastEcho(script.slice(0, script.indexOf('[[ "$(bash scripts/aws/branch-head.sh'))), 'USD_PLAN_PRICES_MIGRATION_PLAN_ONLY_NO_APPLY')
assert.equal(lastEcho(script), 'USD_PLAN_PRICES_MIGRATION_APPLY_VERIFIED=true')
const evidence = workflow.slice(workflow.indexOf('# evidence:begin'), workflow.indexOf('# evidence:end'))
  .split('\n').filter((line) => !line.trim().startsWith('#')).join('\n')
assert.match(evidence, /grep -q "\$EVIDENCE"/, 'the evidence check is present')
assert.doesNotMatch(evidence, /PLAN_VERIFIED/, 'the evidence check never requires the plan-only PLAN_VERIFIED line')
assert.match(evidence, /\^USD_PLAN_PRICES_MIGRATION_PLAN_ONLY_NO_APPLY\$/)
assert.match(evidence, /\^USD_PLAN_PRICES_MIGRATION_APPLY_VERIFIED=true\$/)
assert.match(evidence, /\^USD_PLAN_PRICES_MIGRATION_ALREADY_APPLIED=true\$/)

assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
assert.match(workflow, /Guard migration against a moved branch/)
assert.match(workflow, /environment:\s*staging/)
assert.match(workflow, /environment: staging-apply/)
assert.match(workflow, /bash scripts\/aws\/arm-commit-guard\.sh/)
assert.match(workflow, /USD_PLAN_PRICES_MIGRATION_EXPECTED_SHA/)
assert.match(workflow, /USD_PLAN_PRICES_MIGRATION_ACTION/)
assert.match(workflow, /I_APPROVE_USD_PLAN_PRICES_STAGING_MIGRATION/)
assert.match(workflow, /bash scripts\/aws\/usd-plan-prices-migration\.sh/)
assert.match(workflow, /trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM/)

console.log('USD_PLAN_PRICES_MIGRATION_CONTRACT_VERIFIED=true')
