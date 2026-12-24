import assert from 'node:assert/strict'
import fs, { readdirSync, readFileSync } from 'node:fs'
import { guardAction } from './guard-value.mjs'

const migrations = [
  '0127_apple_sign_in_client_id',
]
// Files that each hold exactly one CREATE INDEX CONCURRENTLY, run outside a transaction by the concurrent-index step.
const concurrentIndexes = [

]
const CONCURRENT_SHAPE = /^create index concurrently if not exists [a-z_][a-z0-9_]{0,62} on public\.[a-z_][a-z0-9_]* (using btree )?\([^;]+\)( where [^;]+)?;$/i
const script = fs.readFileSync('scripts/aws/apple-client-id-migration.sh', 'utf8')
const guard = guardAction(fs.readFileSync('scripts/aws/apple-client-id-migration-action.txt', 'utf8'))
const workflow = fs.readFileSync('.github/workflows/aws-apple-client-id-migration.yml', 'utf8')

const norm = (text) => text.split(/\s+/).filter(Boolean).join(' ')
const statementsOf = (sql) => sql.split('-- statement-breakpoint')
  .map((part) => part.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n').trim())
  .filter(Boolean)

// The only statements that may relax a rule or rewrite rows, word for word, each approved by the owner. The runner's
// ALLOWED list holds the same statements.
const APPROVED = [
  // 0127 needs none: it only adds a column with its check.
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
assert.match(script, /"\$\{APPLE_CLIENT_ID_MIGRATION_EXPECTED_SHA:-\}" =~ \^\[0-9a-f\]\{40\}\$/)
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
// 0127 alters apple_sign_ins (read at an Apple sign-in and an account deletion): the preview and the apply both cap lock waits.
assert.match(script, /^LOCK_TIMEOUT='5s'$/m)
assert.equal(script.match(/SET LOCAL lock_timeout = '\$LOCK_TIMEOUT'/g)?.length, 2, 'lock_timeout in the preview and the apply')
assert.ok(script.indexOf('SET LOCAL lock_timeout') < script.indexOf('for encoded in "${PREVIEW_B64[@]}"'), 'set before the preview statements')
assert.ok(script.lastIndexOf('SET LOCAL lock_timeout') < script.indexOf('for encoded in "${STATEMENT_B64[@]}"'), 'set before the apply statements')

// Prerequisites: refuses to run unless 0123 (apple_sign_ins) is applied, in the ledger and the catalog, and the app role exists.
assert.match(script, /for prerequisite in 0123_message_reports_terms_acceptance; do\n\s+already_applied "\$prerequisite" \|\| \{ echo "Migration \$prerequisite is not applied yet; refusing migration\." >&2; exit 1; \}/)
assert.ok(script.includes('[[ "$PREREQUISITE_TABLES" == "1" ]]'), 'apple_sign_ins must exist')
assert.ok(script.includes('[[ "$APP_ROLE" == "1" ]]'), 'the app role (0066) must exist')
const prerequisites = script.slice(script.indexOf('for prerequisite in'), script.indexOf('PENDING=()'))
assert.ok(prerequisites.indexOf('refusing migration') < script.indexOf('PENDING=()'), 'prerequisites are checked before anything runs')
// Every file is previewed by a plan run (none adds an enum value a later one uses).
for (const name of migrations) {
  assert.ok(script.slice(script.indexOf('PREVIEW_MIGRATIONS=('), script.indexOf('CONCURRENT_INDEX_MIGRATIONS=(')).includes(`"infra/aws/database/migrations/${name}.sql"`), `${name} is previewed`)
}
// After apply: checked in the catalog only (pg_constraint, information_schema, pg_roles), never member rows.
for (const [name, count] of [['APPLE_CLIENT_COLUMN', 1], ['APPLE_CLIENT_CHECK', 1], ['APPLE_APP_ACCESS', 1]]) {
  assert.ok(script.includes(`[[ "$${name}" == "${count}" ]]`), `${name} is checked after apply`)
}
const afterApply = script.slice(script.indexOf('# Checks after apply'), script.indexOf('echo "APPLE_CLIENT_ID_MIGRATION_APPLY_VERIFIED=true"'))
for (const query of afterApply.matchAll(/read_count "([^"]+)"/g)) {
  assert.match(query[1], /\bFROM (pg_constraint|information_schema\.columns|pg_roles|pg_indexes)\b/, `after-apply check reads the catalog only: ${query[1].slice(0, 60)}`)
  assert.doesNotMatch(query[1], /FROM public\./, 'no after-apply check reads a member table')
}

// 0127 exactly as reviewed: one new column with its check on apple_sign_ins. No row rewritten, nothing dropped.
const sql = fs.readFileSync('infra/aws/database/migrations/0127_apple_sign_in_client_id.sql', 'utf8')
assert.deepEqual(statementsOf(sql).map(norm), [
  "alter table public.apple_sign_ins add column if not exists apple_client_id text not null default 'net.seanshore.app' constraint apple_sign_ins_client_id_check check (apple_client_id in ('net.seanshore.app', 'net.seanshore.app.preview'));",
])
assert.doesNotMatch(statementsOf(sql).join('\n'), /\bupdate\s+public\.|\bdelete\s+from\b|\btruncate\b|\bdrop\b/i, '0127 rewrites no rows and drops nothing')
assert.doesNotMatch(sql, /[^\x00-\x7f]/, '0127 is plain ASCII for the Data API')
// The bundle ids are the app's: the store app (MOBILE_APP_PACKAGE) and its staff test build.
const appConfig = fs.readFileSync('src/features/mobile-api/app-integrity/config.ts', 'utf8')
assert.match(appConfig, /export const MOBILE_APP_PACKAGE = 'net\.seanshore\.app'/)
assert.match(fs.readFileSync('src/features/mobile-api/apple/config.ts', 'utf8'), /export const APPLE_PREVIEW_CLIENT_ID = `\$\{MOBILE_APP_PACKAGE\}\.preview`/)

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
const plan = script.slice(script.indexOf('if [[ "$ACTION" == "plan" ]]; then'), script.indexOf('echo "APPLE_CLIENT_ID_MIGRATION_PLAN_ONLY_NO_APPLY"'))
assert.ok(plan.length > 0, 'the plan preview is present')
assert.match(plan, /rollback_transaction "\$PREVIEW_TX"/)
assert.doesNotMatch(plan, /commit-transaction|sea_n_shore_applied_migrations/, 'the preview never commits')

// Evidence: each path prints its own last line, and the workflow requires only that line for the run's action.
const lastEcho = (text) => [...text.matchAll(/^\s*echo "(APPLE_CLIENT_ID_MIGRATION_[A-Z_]+(?:=true)?)"$/gm)].at(-1)?.[1]
const nothingPending = script.slice(script.indexOf('if [[ "${#PENDING[@]}" -eq 0 ]]; then'), script.indexOf('if [[ "$ACTION" == "plan" ]]; then'))
assert.equal(lastEcho(nothingPending), 'APPLE_CLIENT_ID_MIGRATION_ALREADY_APPLIED=true')
assert.equal(lastEcho(script.slice(0, script.indexOf('[[ "$(bash scripts/aws/branch-head.sh'))), 'APPLE_CLIENT_ID_MIGRATION_PLAN_ONLY_NO_APPLY')
assert.equal(lastEcho(script), 'APPLE_CLIENT_ID_MIGRATION_APPLY_VERIFIED=true')
const evidence = workflow.slice(workflow.indexOf('# evidence:begin'), workflow.indexOf('# evidence:end'))
  .split('\n').filter((line) => !line.trim().startsWith('#')).join('\n')
assert.match(evidence, /grep -q "\$EVIDENCE"/, 'the evidence check is present')
assert.doesNotMatch(evidence, /PLAN_VERIFIED/, 'the evidence check never requires the plan-only PLAN_VERIFIED line')
assert.match(evidence, /\^APPLE_CLIENT_ID_MIGRATION_PLAN_ONLY_NO_APPLY\$/)
assert.match(evidence, /\^APPLE_CLIENT_ID_MIGRATION_APPLY_VERIFIED=true\$/)
assert.match(evidence, /\^APPLE_CLIENT_ID_MIGRATION_ALREADY_APPLIED=true\$/)

assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
assert.match(workflow, /Guard migration against a moved branch/)
assert.match(workflow, /environment:\s*staging/)
assert.match(workflow, /environment: staging-apply/)
assert.match(workflow, /bash scripts\/aws\/arm-commit-guard\.sh/)
assert.match(workflow, /APPLE_CLIENT_ID_MIGRATION_EXPECTED_SHA/)
assert.match(workflow, /APPLE_CLIENT_ID_MIGRATION_ACTION/)
assert.match(workflow, /I_APPROVE_APPLE_CLIENT_ID_STAGING_MIGRATION/)
assert.match(workflow, /bash scripts\/aws\/apple-client-id-migration\.sh/)
assert.match(workflow, /trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM/)

console.log('APPLE_CLIENT_ID_MIGRATION_CONTRACT_VERIFIED=true')
