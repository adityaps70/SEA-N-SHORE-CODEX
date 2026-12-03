import assert from 'node:assert/strict'
import fs, { readdirSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { guardAction } from './guard-value.mjs'

const migrations = [
  '0116_organization_closure',
]
// Files that each hold exactly one CREATE INDEX CONCURRENTLY, run outside a transaction by the concurrent-index step.
const concurrentIndexes = [

]
const CONCURRENT_SHAPE = /^create index concurrently if not exists [a-z_][a-z0-9_]{0,62} on public\.[a-z_][a-z0-9_]* (using btree )?\([^;]+\)( where [^;]+)?;$/i
const script = fs.readFileSync('scripts/aws/organization-closure-migration.sh', 'utf8')
const guard = guardAction(fs.readFileSync('scripts/aws/organization-closure-migration-action.txt', 'utf8'))
const workflow = fs.readFileSync('.github/workflows/aws-organization-closure-migration.yml', 'utf8')

const norm = (text) => text.split(/\s+/).filter(Boolean).join(' ')
const statementsOf = (sql) => sql.split('-- statement-breakpoint')
  .map((part) => part.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n').trim())
  .filter(Boolean)

// The only statements that may relax a rule or rewrite rows, word for word, each approved by the owner. The runner's
// ALLOWED list holds the same statements.
const APPROVED = [
]

assert.ok(['plan', 'migrate-once', 'close-once'].includes(guard))

// Organization closure (owner, 3 Dec): close-once runs the data fix that closes the test organization of the live
// Cashfree test. It writes only companies, audit_events and search_documents, deletes nothing, and refuses (raises,
// so the transaction rolls back) unless exactly one open organization matches, its creator is a platform
// administrator and none of its checkouts is still live at Cashfree.
const fix = 'infra/aws/database/data-fixes/close_anchor_sandbox.sql'
const fixSql = fs.readFileSync(fix, 'utf8')
assert.ok(script.includes(`"${fix}"`), 'the runner lists the data fix')
assert.ok(workflow.includes(`- ${fix}`), 'the workflow watches the data fix')
assert.ok(workflow.slice(workflow.indexOf('RUNNER_FILES:')).split('\n')[0].includes(fix), 'a change to the data fix runs a plan')
const fixStatements = statementsOf(fixSql)
assert.equal(fixStatements.length, 1, 'the data fix is one DO block (its checks and writes succeed or fail together)')
const fixCode = fixStatements[0].split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
assert.match(fixCode, /^do \$\$/i)
const writes = [...fixCode.matchAll(/\b(?:insert\s+into|update)\s+(public\.[a-z_]+)/gi)].map((m) => m[1])
assert.deepEqual(writes, ['public.companies', 'public.audit_events', 'public.search_documents'], 'the data fix writes only the closure, its audit row and the search document')
assert.doesNotMatch(fixCode, /\b(delete\s+from|truncate|drop|alter|grant|revoke)\b/i, 'the data fix deletes, drops and alters nothing')
// Which organization: the test organization's name, created on 3 Dec in India time, still open, and exactly one.
const MATCH = "c.name = 'Anchor Sandbox' and (c.created_at at time zone 'Asia/Kolkata')::date = date '2026-12-03'"
assert.equal(norm(fixCode).toLowerCase().split(MATCH.toLowerCase()).length - 1, 3, 'every lookup uses the same match')
assert.match(fixCode, /if open_matches <> 1 then\s+raise exception 'org_closure_more_than_one_match'/)
assert.match(fixCode, /raise exception 'org_closure_no_match'/)
assert.match(fixCode, /for update;/, 'the organization row is locked before it is checked and closed')
// Its creator is a platform administrator (user_roles 'administrator', as adminRepository checks).
assert.match(fixCode, /platform_role\.user_id = creator_id and platform_role\.role::text = 'administrator'[\s\S]*raise exception 'org_closure_creator_not_platform_admin'/)
// No checkout still live at Cashfree: the same rule as the app's liveCashfreeCheckoutSql.
const liveRule = fs.readFileSync('src/features/billing/live-checkout-sql.ts', 'utf8')
for (const fragment of [
  "status in ('active', 'on_hold', 'paused')",
  "status in ('created', 'pending_approval') and",
  "created_at > now() - interval '7 days'",
  "coalesce(",
  "provider_status, '') not in ('CANCELLED', 'CUSTOMER_CANCELLED', 'COMPLETED', 'EXPIRED', 'CARD_EXPIRED')",
  "updated_at > now() - interval '60 days'",
]) {
  assert.ok(fixCode.includes(fragment), `the data fix checks: ${fragment}`)
  assert.ok(liveRule.includes(fragment), `the app's live-checkout rule checks: ${fragment}`)
}
assert.match(fixCode, /raise exception 'org_closure_live_cashfree_checkout'/)
assert.ok(fixCode.indexOf("raise exception 'org_closure_live_cashfree_checkout'") < fixCode.indexOf('update public.companies'), 'every check runs before the first write')
// The closure and its audit row, in the admin action's shape.
assert.match(fixCode, /set closed_at = now\(\), closed_by = creator_id, closed_reason = closure_reason\s+where id = target_id and closed_at is null/)
assert.match(fixCode, /values \(creator_id, 'organization\.closed', 'company', target_id::text,\s+jsonb_build_object\('reason', closure_reason, 'source', 'data_fix'\)\)/)
assert.match(fixCode, /closure_reason constant text := 'Test organization for the live Cashfree test \(owner request, 3 Dec\)'/)
assert.match(fixCode, /set visibility = 'hidden', updated_at = now\(\)\s+where kind = 'org' and entity_id = target_id/)
// Refusal codes carry no row contents.
for (const m of fixCode.matchAll(/raise exception '([^']*)'/g)) assert.match(m[1], /^org_closure_[a-z_]+$/, 'a refusal is a fixed code')
assert.doesNotMatch(fixCode, /raise (notice|warning|info)/i, 'the data fix prints nothing')
assert.match(script, /ORG_CLOSURE_MAX_ORGANIZATIONS=1\n/, 'at most the one approved organization may change')
const closurePath = script.slice(script.indexOf('if [[ "$ACTION" == "close-once" ]]; then'), script.indexOf('if [[ "${#PENDING[@]}" -eq 0 ]]; then'))
assert.ok(closurePath.length > 0, 'the close-once path is present')
assert.match(closurePath, /\[\[ "\$\{#PENDING\[@\]\}" -eq 0 \]\] \|\|/, 'close-once needs 0116 applied')
assert.match(closurePath, /bash scripts\/aws\/branch-head\.sh refs\/heads\/feat\/aws-native-phase-0-1/, 'close-once refuses a moved branch')
const closureStep = script.slice(script.indexOf('closure_fix_in_tx() {'), script.indexOf('if [[ "$ACTION" == "close-once" ]]; then'))
assert.match(closureStep, /pg_advisory_xact_lock/)
assert.ok(closureStep.indexOf('CLOSURE_CLOSED <= ORG_CLOSURE_MAX_ORGANIZATIONS && CLOSURE_AUDIT == CLOSURE_CLOSED') < closureStep.indexOf('commit-transaction'), 'the one-organization cap is checked before the commit')
assert.ok(closureStep.includes('if [[ "$mode" != commit ]]; then\n    rollback_transaction "$tx"'), 'a preview always rolls back')
assert.ok(closureStep.includes('[[ -n "$CLOSURE_REFUSED" ]]'), 'a refusal is reported')
assert.match(closureStep, /\[\[ "\$mode" == commit \]\] && \{ echo "The organization closure data fix refused/, 'a refused close-once fails the run')
// Counts only: the runner never selects names, emails, ids or row contents from the closure.
for (const line of closureStep.split('\n').filter((l) => /\becho\b/.test(l))) {
  assert.doesNotMatch(line, /\$\{?(output|tx)\b/, `prints counts and codes only: ${line.trim().slice(0, 80)}`)
}
assert.doesNotMatch(closureStep, /SELECT (?!count\(\*\)|pg_advisory)/, 'the closure step reads counts only')
// Dispatch stays plan / migrate-once: close-once runs only from an owner-merged arm.
assert.match(workflow, /options:\n\s+- plan\n\s+- migrate-once\n\s+default: plan/)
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
assert.match(script, /"\$\{ORGANIZATION_CLOSURE_MIGRATION_EXPECTED_SHA:-\}" =~ \^\[0-9a-f\]\{40\}\$/)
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
assert.match(script, /already_applied 0114_plan_coupons/, 'organization closure follows 0114_plan_coupons')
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
const plan = script.slice(script.indexOf('if [[ "$ACTION" == "plan" ]]; then'), script.indexOf('echo "ORGANIZATION_CLOSURE_MIGRATION_PLAN_ONLY_NO_APPLY"'))
assert.ok(plan.length > 0, 'the plan preview is present')
assert.match(plan, /rollback_transaction "\$PREVIEW_TX"/)
assert.doesNotMatch(plan, /commit-transaction|sea_n_shore_applied_migrations/, 'the preview never commits')

// Evidence: each path prints its own last line, and the workflow requires only that line for the run's action.
const lastEcho = (text) => [...text.matchAll(/^\s*echo "(ORGANIZATION_CLOSURE_MIGRATION_[A-Z_]+(?:=true)?)"$/gm)].at(-1)?.[1]
const nothingPending = script.slice(script.indexOf('if [[ "${#PENDING[@]}" -eq 0 ]]; then'), script.indexOf('if [[ "$ACTION" == "plan" ]]; then'))
assert.equal(lastEcho(nothingPending), 'ORGANIZATION_CLOSURE_MIGRATION_ALREADY_APPLIED=true')
assert.equal(lastEcho(script.slice(0, script.indexOf('[[ "$(bash scripts/aws/branch-head.sh'))), 'ORGANIZATION_CLOSURE_MIGRATION_PLAN_ONLY_NO_APPLY')
assert.equal(lastEcho(script), 'ORGANIZATION_CLOSURE_MIGRATION_APPLY_VERIFIED=true')
const evidence = workflow.slice(workflow.indexOf('# evidence:begin'), workflow.indexOf('# evidence:end'))
  .split('\n').filter((line) => !line.trim().startsWith('#')).join('\n')
assert.match(evidence, /grep -q "\$EVIDENCE"/, 'the evidence check is present')
assert.doesNotMatch(evidence, /PLAN_VERIFIED/, 'the evidence check never requires the plan-only PLAN_VERIFIED line')
assert.match(evidence, /\^ORGANIZATION_CLOSURE_MIGRATION_PLAN_ONLY_NO_APPLY\$/)
assert.match(evidence, /\^ORGANIZATION_CLOSURE_MIGRATION_APPLY_VERIFIED=true\$/)
assert.match(evidence, /\^ORGANIZATION_CLOSURE_MIGRATION_ALREADY_APPLIED=true\$/)

assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
assert.match(workflow, /Guard migration against a moved branch/)
assert.match(workflow, /environment:\s*staging/)
assert.match(workflow, /environment: staging-apply/)
assert.match(workflow, /bash scripts\/aws\/arm-commit-guard\.sh/)
assert.match(workflow, /ORGANIZATION_CLOSURE_MIGRATION_EXPECTED_SHA/)
assert.match(workflow, /ORGANIZATION_CLOSURE_MIGRATION_ACTION/)
assert.match(workflow, /I_APPROVE_ORGANIZATION_CLOSURE_STAGING_MIGRATION/)
assert.match(workflow, /bash scripts\/aws\/organization-closure-migration\.sh/)
assert.match(workflow, /trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM/)

// Regression (plan run 47072597840): closure_counts must print one full line. Without the newline `read` returns
// non-zero and set -euo pipefail ends the run silently right after the pending list. Run the real function in bash.
{
  const closureCounts = script.match(/^closure_counts\(\) \{\n[\s\S]*?\n\}\n/m)
  assert.ok(closureCounts, 'closure_counts() is defined as a block')
  const probe = `set -euo pipefail\ntx_count() { echo 7; }\n${closureCounts[0]}read -r closed audit < <(closure_counts tx)\necho "closed=$closed audit=$audit"\n`
  const run = spawnSync('bash', ['-c', probe], { encoding: 'utf8' })
  assert.equal(run.status, 0, `closure_counts + read must survive set -e: ${run.stderr}`)
  assert.equal(run.stdout, 'closed=7 audit=7\n')
}

console.log('ORGANIZATION_CLOSURE_MIGRATION_CONTRACT_VERIFIED=true')
