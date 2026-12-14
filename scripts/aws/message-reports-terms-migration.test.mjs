import assert from 'node:assert/strict'
import fs, { readdirSync, readFileSync } from 'node:fs'
import { guardAction } from './guard-value.mjs'

const migrations = [
  '0123_message_reports_terms_acceptance',
]
// Files that each hold exactly one CREATE INDEX CONCURRENTLY, run outside a transaction by the concurrent-index step.
const concurrentIndexes = [

]
const CONCURRENT_SHAPE = /^create index concurrently if not exists [a-z_][a-z0-9_]{0,62} on public\.[a-z_][a-z0-9_]* (using btree )?\([^;]+\)( where [^;]+)?;$/i
const script = fs.readFileSync('scripts/aws/message-reports-terms-migration.sh', 'utf8')
const guard = guardAction(fs.readFileSync('scripts/aws/message-reports-terms-migration-action.txt', 'utf8'))
const workflow = fs.readFileSync('.github/workflows/aws-message-reports-terms-migration.yml', 'utf8')

const norm = (text) => text.split(/\s+/).filter(Boolean).join(' ')
const statementsOf = (sql) => sql.split('-- statement-breakpoint')
  .map((part) => part.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n').trim())
  .filter(Boolean)

// The only statements that may relax a rule or rewrite rows, word for word, each approved by the owner. The runner's
// ALLOWED list holds the same statements.
const APPROVED = [
  // 0123 widens three check constraints (drop if exists + add again with a longer list, in one statement); every value
  // the old lists allowed stays allowed, so no existing row can fail them.
  "alter table public.content_reports drop constraint if exists content_reports_target_type_check, add constraint content_reports_target_type_check check ( target_type in ('post', 'comment', 'job', 'event', 'profile', 'group', 'course_review', 'message') );",
  "alter table public.moderation_actions drop constraint if exists moderation_actions_target_type_check, add constraint moderation_actions_target_type_check check ( target_type in ('post', 'comment', 'job', 'event', 'profile', 'group', 'course_review', 'message') );",
  "alter table public.content_reports drop constraint if exists content_reports_reason_check, add constraint content_reports_reason_check check ( reason in ( 'spam', 'scam', 'misinformation', 'harassment', 'hate_or_abuse', 'unsafe_or_illegal', 'recruitment_fee', 'fake_company', 'misleading_salary', 'false_vacancy', 'suspicious_communication', 'inappropriate_content', 'impersonation', 'spam_or_scam', 'fake_profile', 'sexual_content', 'threats_or_violence', 'other' ) );",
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
assert.match(script, /"\$\{MESSAGE_REPORTS_TERMS_MIGRATION_EXPECTED_SHA:-\}" =~ \^\[0-9a-f\]\{40\}\$/)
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
// 0123 alters auth_sessions (read on every signed-in request): the preview and the apply both cap lock waits.
assert.match(script, /^LOCK_TIMEOUT='5s'$/m)
assert.equal(script.match(/SET LOCAL lock_timeout = '\$LOCK_TIMEOUT'/g)?.length, 2, 'lock_timeout in the preview and the apply')
assert.ok(script.indexOf('SET LOCAL lock_timeout') < script.indexOf('for encoded in "${PREVIEW_B64[@]}"'), 'set before the preview statements')
assert.ok(script.lastIndexOf('SET LOCAL lock_timeout') < script.indexOf('for encoded in "${STATEMENT_B64[@]}"'), 'set before the apply statements')

// Prerequisites: refuses to run unless they are applied (ledger for 0055 and 0075, catalog for the older ones).
assert.match(script, /for prerequisite in 0055_community_groups_tagging 0075_learning_round_c 0088_site_fixes_round_h_release_2_seo; do\n\s+already_applied "\$prerequisite" \|\| \{ echo "Migration \$prerequisite is not applied yet; refusing migration\." >&2; exit 1; \}/)
assert.ok(script.includes('[[ "$PREREQUISITE_TABLES" == "4" ]]'), 'profiles, content_reports, moderation_actions and auth_sessions must exist')
assert.ok(script.includes('[[ "$PREREQUISITE_CHECKS" == "3" ]]'), 'the three checks 0123 widens must exist')
assert.ok(script.includes('[[ "$APP_ROLE" == "1" ]]'), 'the app role (0066) must exist')
const prerequisites = script.slice(script.indexOf('for prerequisite in'), script.indexOf('PENDING=()'))
assert.ok(prerequisites.indexOf('refusing migration') < script.indexOf('PENDING=()'), 'prerequisites are checked before anything runs')
// Every file is previewed by a plan run (none adds an enum value a later one uses).
for (const name of migrations) {
  assert.ok(script.slice(script.indexOf('PREVIEW_MIGRATIONS=('), script.indexOf('CONCURRENT_INDEX_MIGRATIONS=(')).includes(`"infra/aws/database/migrations/${name}.sql"`), `${name} is previewed`)
}
// After apply: checked in the catalog only (pg_constraint, information_schema, pg_roles), never member rows.
for (const [name, count] of [['TARGET_CHECKS', 2], ['REASON_CHECK', 1], ['TERMS_COLUMNS', 4], ['TERMS_CONSTRAINTS', 4], ['TERMS_APP_ACCESS', 1], ['APP_CLIENT_COLUMN', 1], ['APPLE_COLUMNS', 5], ['APPLE_CONSTRAINTS', 4], ['APPLE_INDEX', 1], ['APPLE_APP_ACCESS', 1]]) {
  assert.ok(script.includes(`[[ "$${name}" == "${count}" ]]`), `${name} is checked after apply`)
}
const afterApply = script.slice(script.indexOf('# Checks after apply'), script.indexOf('echo "MESSAGE_REPORTS_TERMS_MIGRATION_APPLY_VERIFIED=true"'))
for (const query of afterApply.matchAll(/read_count "([^"]+)"/g)) {
  assert.match(query[1], /\bFROM (pg_constraint|information_schema\.columns|pg_roles|pg_indexes)\b/, `after-apply check reads the catalog only: ${query[1].slice(0, 60)}`)
  assert.doesNotMatch(query[1], /FROM public\./, 'no after-apply check reads a member table')
}

// 0123 exactly as reviewed: three widened checks, two new tables (terms_acceptances; apple_sign_ins with its index) and one new column (auth_sessions.app_client). No row rewritten, no table or column dropped.
const sql = fs.readFileSync('infra/aws/database/migrations/0123_message_reports_terms_acceptance.sql', 'utf8')
assert.deepEqual(statementsOf(sql).map(norm), [
  "alter table public.content_reports drop constraint if exists content_reports_target_type_check, add constraint content_reports_target_type_check check ( target_type in ('post', 'comment', 'job', 'event', 'profile', 'group', 'course_review', 'message') );",
  "alter table public.moderation_actions drop constraint if exists moderation_actions_target_type_check, add constraint moderation_actions_target_type_check check ( target_type in ('post', 'comment', 'job', 'event', 'profile', 'group', 'course_review', 'message') );",
  "alter table public.content_reports drop constraint if exists content_reports_reason_check, add constraint content_reports_reason_check check ( reason in ( 'spam', 'scam', 'misinformation', 'harassment', 'hate_or_abuse', 'unsafe_or_illegal', 'recruitment_fee', 'fake_company', 'misleading_salary', 'false_vacancy', 'suspicious_communication', 'inappropriate_content', 'impersonation', 'spam_or_scam', 'fake_profile', 'sexual_content', 'threats_or_violence', 'other' ) );",
  "create table if not exists public.terms_acceptances ( profile_id uuid not null references public.profiles(id) on delete cascade, terms_version text not null, accepted_at timestamptz not null default now(), source text not null, primary key (profile_id, terms_version), constraint terms_acceptances_version_check check (terms_version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'), constraint terms_acceptances_source_check check (source in ('web_onboarding', 'app')) );",
  "alter table public.auth_sessions add column if not exists app_client boolean not null default false;",
  "create table if not exists public.apple_sign_ins ( apple_subject text primary key, cognito_username text not null, refresh_token_ciphertext text not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), constraint apple_sign_ins_subject_check check (char_length(apple_subject) between 1 and 255), constraint apple_sign_ins_username_check check (char_length(cognito_username) between 1 and 128), constraint apple_sign_ins_token_check check (char_length(refresh_token_ciphertext) between 1 and 4096) );",
  "create index if not exists apple_sign_ins_cognito_username_idx on public.apple_sign_ins (cognito_username);",
])
assert.doesNotMatch(statementsOf(sql).join('\n'), /\bupdate\s+public\.|\bdelete\s+from\b|\btruncate\b|\bdrop\s+(table|column|index|not\s+null)\b/i, '0123 rewrites no rows and drops no table, column or index')
assert.doesNotMatch(sql, /[^\x00-\x7f]/, '0123 is plain ASCII for the Data API')
// The new reason list keeps every reason 0029 allowed.
const previousReasons = [...fs.readFileSync('infra/aws/database/migrations/0029_profile_reporting.sql', 'utf8').matchAll(/content_reports_reason_check[\s\S]*?\)\s*\)/g)].at(-1)[0].match(/'[a-z_]+'/g)
for (const reason of previousReasons) assert.ok(sql.includes(reason), `0123 still allows ${reason}`)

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
const plan = script.slice(script.indexOf('if [[ "$ACTION" == "plan" ]]; then'), script.indexOf('echo "MESSAGE_REPORTS_TERMS_MIGRATION_PLAN_ONLY_NO_APPLY"'))
assert.ok(plan.length > 0, 'the plan preview is present')
assert.match(plan, /rollback_transaction "\$PREVIEW_TX"/)
assert.doesNotMatch(plan, /commit-transaction|sea_n_shore_applied_migrations/, 'the preview never commits')

// Evidence: each path prints its own last line, and the workflow requires only that line for the run's action.
const lastEcho = (text) => [...text.matchAll(/^\s*echo "(MESSAGE_REPORTS_TERMS_MIGRATION_[A-Z_]+(?:=true)?)"$/gm)].at(-1)?.[1]
const nothingPending = script.slice(script.indexOf('if [[ "${#PENDING[@]}" -eq 0 ]]; then'), script.indexOf('if [[ "$ACTION" == "plan" ]]; then'))
assert.equal(lastEcho(nothingPending), 'MESSAGE_REPORTS_TERMS_MIGRATION_ALREADY_APPLIED=true')
assert.equal(lastEcho(script.slice(0, script.indexOf('[[ "$(bash scripts/aws/branch-head.sh'))), 'MESSAGE_REPORTS_TERMS_MIGRATION_PLAN_ONLY_NO_APPLY')
assert.equal(lastEcho(script), 'MESSAGE_REPORTS_TERMS_MIGRATION_APPLY_VERIFIED=true')
const evidence = workflow.slice(workflow.indexOf('# evidence:begin'), workflow.indexOf('# evidence:end'))
  .split('\n').filter((line) => !line.trim().startsWith('#')).join('\n')
assert.match(evidence, /grep -q "\$EVIDENCE"/, 'the evidence check is present')
assert.doesNotMatch(evidence, /PLAN_VERIFIED/, 'the evidence check never requires the plan-only PLAN_VERIFIED line')
assert.match(evidence, /\^MESSAGE_REPORTS_TERMS_MIGRATION_PLAN_ONLY_NO_APPLY\$/)
assert.match(evidence, /\^MESSAGE_REPORTS_TERMS_MIGRATION_APPLY_VERIFIED=true\$/)
assert.match(evidence, /\^MESSAGE_REPORTS_TERMS_MIGRATION_ALREADY_APPLIED=true\$/)

assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
assert.match(workflow, /Guard migration against a moved branch/)
assert.match(workflow, /environment:\s*staging/)
assert.match(workflow, /environment: staging-apply/)
assert.match(workflow, /bash scripts\/aws\/arm-commit-guard\.sh/)
assert.match(workflow, /MESSAGE_REPORTS_TERMS_MIGRATION_EXPECTED_SHA/)
assert.match(workflow, /MESSAGE_REPORTS_TERMS_MIGRATION_ACTION/)
assert.match(workflow, /I_APPROVE_MESSAGE_REPORTS_TERMS_STAGING_MIGRATION/)
assert.match(workflow, /bash scripts\/aws\/message-reports-terms-migration\.sh/)
assert.match(workflow, /trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM/)

console.log('MESSAGE_REPORTS_TERMS_MIGRATION_CONTRACT_VERIFIED=true')
