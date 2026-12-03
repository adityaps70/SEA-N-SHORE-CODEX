import assert from 'node:assert/strict'
import fs, { readdirSync, readFileSync } from 'node:fs'
import { guardAction } from './guard-value.mjs'

const migrations = [
  '0115_plan_coupon_discounts',
]
// Files that each hold exactly one CREATE INDEX CONCURRENTLY, run outside a transaction by the concurrent-index step.
const concurrentIndexes = [

]
const CONCURRENT_SHAPE = /^create index concurrently if not exists [a-z_][a-z0-9_]{0,62} on public\.[a-z_][a-z0-9_]* (using btree )?\([^;]+\)( where [^;]+)?;$/i
const script = fs.readFileSync('scripts/aws/plan-coupon-discounts-migration.sh', 'utf8')
const guard = guardAction(fs.readFileSync('scripts/aws/plan-coupon-discounts-migration-action.txt', 'utf8'))
const workflow = fs.readFileSync('.github/workflows/aws-plan-coupon-discounts-migration.yml', 'utf8')

const norm = (text) => text.split(/\s+/).filter(Boolean).join(' ')
const statementsOf = (sql) => sql.split('-- statement-breakpoint')
  .map((part) => part.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n').trim())
  .filter(Boolean)

// The only statements that may relax a rule or rewrite rows, word for word, each approved by the owner. The runner's
// ALLOWED list holds the same statements.
const APPROVED = [
  // Owner, 2 Dec: admin-only daily test prices. Each interval check keeps every value it allowed before and adds 'day'
  // only for an admin-only price / admin test checkout; a coupon may name 'day'.
  "alter table public.plan_prices drop constraint if exists plan_prices_interval_check, add constraint plan_prices_interval_check check (billing_interval in ('month', 'half_year', 'year') or (billing_interval = 'day' and admin_only));",
  "alter table public.subscription_checkouts drop constraint if exists subscription_checkouts_interval_check, add constraint subscription_checkouts_interval_check check (billing_interval in ('month', 'half_year', 'year') or (billing_interval = 'day' and admin_test));",
  "alter table public.plan_coupons drop constraint if exists plan_coupons_intervals_check, add constraint plan_coupons_intervals_check check (cardinality(intervals) between 1 and 4 and intervals <@ array['month', 'half_year', 'year', 'day']::text[]);",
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
assert.match(script, /"\$\{PLAN_COUPON_DISCOUNTS_MIGRATION_EXPECTED_SHA:-\}" =~ \^\[0-9a-f\]\{40\}\$/)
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
assert.match(script, /already_applied 0114_plan_coupons/, 'plan coupon discounts follow 0114_plan_coupons')
// Every file is previewed by a plan run (none adds an enum value a later one uses).
for (const name of migrations) {
  assert.ok(script.slice(script.indexOf('PREVIEW_MIGRATIONS=('), script.indexOf('CONCURRENT_INDEX_MIGRATIONS=(')).includes(`"infra/aws/database/migrations/${name}.sql"`), `${name} is previewed`)
}
// After apply: the new columns, the two checks and the index are checked in the catalog (never member rows).
assert.match(script, /\[\[ "\$CHECKOUT_COLUMNS" == "3" \]\]/, 'the three checkout columns are checked after apply')
assert.match(script, /\[\[ "\$PAYMENT_COLUMN" == "1" \]\]/, 'the payment column is checked after apply')
assert.match(script, /\[\[ "\$CHECKS" == "2" \]\]/, 'both checkout checks are checked after apply')
assert.match(script, /index_state subscription_checkouts_merchant_due_idx\)" == "valid"/, 'the merchant charges index is checked after apply')
for (const name of ['charge_mode', 'coupon_amount_minor', 'coupon_payments', 'notice_sent_at', 'subscription_checkouts_charge_mode_check', 'subscription_checkouts_coupon_discount_check']) {
  assert.ok(script.includes(`'${name}'`), `the schema check names ${name}`)
}

// Part B (owner 1 Dec): additive only. Every existing checkout stays on Cashfree's automatic charging ('auto' is the
// default and the only value an existing row can take), and only a checkout with both discount figures is 'merchant'.
const sql = fs.readFileSync('infra/aws/database/migrations/0115_plan_coupon_discounts.sql', 'utf8')
assert.match(sql, /add column if not exists charge_mode text not null default 'auto';/)
assert.match(sql, /check \(charge_mode in \('auto', 'merchant'\)\)/)
assert.match(norm(sql), /\(charge_mode = 'auto' and coupon_amount_minor is null and coupon_payments is null\)/)
assert.match(norm(sql), /charge_mode = 'merchant' and coupon_amount_minor is not null and coupon_payments is not null and coupon_amount_minor >= 100 and coupon_amount_minor < amount_minor and coupon_payments between 1 and 36/)
assert.match(sql, /add column if not exists notice_sent_at timestamptz;/)
// Nothing is rewritten or dropped, apart from the three owner-approved interval checks replaced word for word.
assert.doesNotMatch(statementsOf(sql).filter((statement) => !APPROVED.includes(norm(statement))).join('\n'), /\bupdate\b|\bdelete\b|\bdrop\b/i, '0115 rewrites and drops nothing else')
assert.equal(statementsOf(sql).filter((statement) => APPROVED.includes(norm(statement))).length, 3, 'exactly the three approved interval checks are replaced')
assert.doesNotMatch(sql, /[^\x00-\x7f]/, '0115 is plain ASCII for the Data API')

// Owner (2 Dec): admin-only test prices. Every existing price and checkout stays a member one (defaults false); each
// replaced interval check still allows month, half_year and year for everyone, and 'day' only for admin-only rows.
assert.match(sql, /add column if not exists admin_only boolean not null default false;/)
assert.match(sql, /add column if not exists admin_test boolean not null default false;/)
assert.match(sql, /check \(not admin_only or amount_minor >= 1000\)/, 'an admin-only test price is at least Rs 10')
for (const statement of APPROVED) {
  assert.match(statement, /(in \(|array\[)'month', 'half_year', 'year'/, 'every value allowed before stays allowed')
}
assert.match(APPROVED[0], /or \(billing_interval = 'day' and admin_only\)\);$/)
assert.match(APPROVED[1], /or \(billing_interval = 'day' and admin_test\)\);$/)
assert.match(APPROVED[2], /between 1 and 4 and intervals <@ array\['month', 'half_year', 'year', 'day'\]::text\[\]\);$/)
assert.match(script, /\[\[ "\$ADMIN_COLUMNS" == "2" \]\]/, 'the two admin test columns are checked after apply')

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
const plan = script.slice(script.indexOf('if [[ "$ACTION" == "plan" ]]; then'), script.indexOf('echo "PLAN_COUPON_DISCOUNTS_MIGRATION_PLAN_ONLY_NO_APPLY"'))
assert.ok(plan.length > 0, 'the plan preview is present')
assert.match(plan, /rollback_transaction "\$PREVIEW_TX"/)
assert.doesNotMatch(plan, /commit-transaction|sea_n_shore_applied_migrations/, 'the preview never commits')

// Evidence: each path prints its own last line, and the workflow requires only that line for the run's action.
const lastEcho = (text) => [...text.matchAll(/^\s*echo "(PLAN_COUPON_DISCOUNTS_MIGRATION_[A-Z_]+(?:=true)?)"$/gm)].at(-1)?.[1]
const nothingPending = script.slice(script.indexOf('if [[ "${#PENDING[@]}" -eq 0 ]]; then'), script.indexOf('if [[ "$ACTION" == "plan" ]]; then'))
assert.equal(lastEcho(nothingPending), 'PLAN_COUPON_DISCOUNTS_MIGRATION_ALREADY_APPLIED=true')
assert.equal(lastEcho(script.slice(0, script.indexOf('[[ "$(bash scripts/aws/branch-head.sh'))), 'PLAN_COUPON_DISCOUNTS_MIGRATION_PLAN_ONLY_NO_APPLY')
assert.equal(lastEcho(script), 'PLAN_COUPON_DISCOUNTS_MIGRATION_APPLY_VERIFIED=true')
const evidence = workflow.slice(workflow.indexOf('# evidence:begin'), workflow.indexOf('# evidence:end'))
  .split('\n').filter((line) => !line.trim().startsWith('#')).join('\n')
assert.match(evidence, /grep -q "\$EVIDENCE"/, 'the evidence check is present')
assert.doesNotMatch(evidence, /PLAN_VERIFIED/, 'the evidence check never requires the plan-only PLAN_VERIFIED line')
assert.match(evidence, /\^PLAN_COUPON_DISCOUNTS_MIGRATION_PLAN_ONLY_NO_APPLY\$/)
assert.match(evidence, /\^PLAN_COUPON_DISCOUNTS_MIGRATION_APPLY_VERIFIED=true\$/)
assert.match(evidence, /\^PLAN_COUPON_DISCOUNTS_MIGRATION_ALREADY_APPLIED=true\$/)

assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
assert.match(workflow, /Guard migration against a moved branch/)
assert.match(workflow, /environment:\s*staging/)
assert.match(workflow, /environment: staging-apply/)
assert.match(workflow, /bash scripts\/aws\/arm-commit-guard\.sh/)
assert.match(workflow, /PLAN_COUPON_DISCOUNTS_MIGRATION_EXPECTED_SHA/)
assert.match(workflow, /PLAN_COUPON_DISCOUNTS_MIGRATION_ACTION/)
assert.match(workflow, /I_APPROVE_PLAN_COUPON_DISCOUNTS_STAGING_MIGRATION/)
assert.match(workflow, /bash scripts\/aws\/plan-coupon-discounts-migration\.sh/)
assert.match(workflow, /trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM/)

console.log('PLAN_COUPON_DISCOUNTS_MIGRATION_CONTRACT_VERIFIED=true')
