import assert from 'node:assert/strict'
import fs, { readdirSync, readFileSync } from 'node:fs'
import { guardAction } from './guard-value.mjs'

const migrations = [
  '0130_search_org_posts_without_writer',
  '0133_job_closing_soon_notification_type',
  '0134_company_private_training',
  '0135_private_training_included_courses',
]
// Files that each hold exactly one CREATE INDEX CONCURRENTLY, run outside a transaction by the concurrent-index step.
const concurrentIndexes = [

]
const CONCURRENT_SHAPE = /^create index concurrently if not exists [a-z_][a-z0-9_]{0,62} on public\.[a-z_][a-z0-9_]* (using btree )?\([^;]+\)( where [^;]+)?;$/i
const script = fs.readFileSync('scripts/aws/january-migration.sh', 'utf8')
const guard = guardAction(fs.readFileSync('scripts/aws/january-migration-action.txt', 'utf8'))
const workflow = fs.readFileSync('.github/workflows/aws-january-migration.yml', 'utf8')

const norm = (text) => text.split(/\s+/).filter(Boolean).join(' ')
const statementsOf = (sql) => sql.split('-- statement-breakpoint')
  .map((part) => part.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n').trim())
  .filter(Boolean)

// The only statements that may relax a rule or rewrite rows, word for word, each approved by the owner. The runner's
// ALLOWED list holds the same statements.
const APPROVED = [
  // None. 0130 replaces two functions and re-indexes organization posts through one of them (no row of a member table
  // is rewritten; only the derived search index rows of organization posts). 0133 adds one enum value. 0134 only adds
  // (its checks ride on their new columns) and replaces the course search function and trigger. 0135 only adds.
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
assert.match(script, /"\$\{JANUARY_MIGRATION_EXPECTED_SHA:-\}" =~ \^\[0-9a-f\]\{40\}\$/)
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
// 0130 writes search_documents, which the triggers write on every post insert and edit: the preview and the apply both
// cap lock waits, short, so posting never queues behind the run for long.
assert.match(script, /^LOCK_TIMEOUT='2s'$/m)
assert.equal(script.match(/SET LOCAL lock_timeout = '\$LOCK_TIMEOUT'/g)?.length, 2, 'lock_timeout in the preview and the apply')
assert.ok(script.indexOf('SET LOCAL lock_timeout') < script.indexOf('for encoded in "${PREVIEW_B64[@]}"'), 'set before the preview statements')
assert.ok(script.lastIndexOf('SET LOCAL lock_timeout') < script.indexOf('for encoded in "${STATEMENT_B64[@]}"'), 'set before the apply statements')

// Prerequisites: refuses to run unless 0085 (search_documents and the search functions) is applied, in the ledger and
// the catalog, and the app role exists.
assert.match(script, /for prerequisite in 0085_algorithms_round_g_release_2 0132_promo_free_codes; do\n\s+already_applied "\$prerequisite" \|\| \{ echo "Migration \$prerequisite is not applied yet; refusing migration\." >&2; exit 1; \}/)
assert.ok(script.includes('[[ "$PREREQUISITE_TABLES" == "4" ]]'), 'search_documents, learning_courses, companies and profiles must exist')
assert.ok(script.includes("to_regclass('public.search_documents'), to_regclass('public.learning_courses'), to_regclass('public.companies'), to_regclass('public.profiles')"), 'the tables checked')
assert.ok(script.includes('[[ "$PREREQUISITE_FUNCTIONS" == "4" ]]'), 'the post and course search functions must exist')
assert.ok(script.includes("to_regprocedure('public.search_refresh_posts(uuid[])'), to_regprocedure('public.search_on_profile()'), to_regprocedure('public.search_refresh_courses(uuid[])'), to_regprocedure('public.search_on_course()')"), 'the functions checked are the ones 0130 and 0134 replace or call')
assert.ok(script.includes('[[ "$PREREQUISITE_TYPE" == "1" ]]'), 'the notification type 0133 extends must exist')
assert.ok(script.includes('[[ "$APP_ROLE" == "1" ]]'), 'the app role (0066) must exist')
const prerequisites = script.slice(script.indexOf('for prerequisite in'), script.indexOf('PENDING=()'))
assert.ok(prerequisites.indexOf('refusing migration') < script.indexOf('PENDING=()'), 'prerequisites are checked before anything runs')
// Every file is previewed by a plan run (none adds an enum value a later one uses).
for (const name of migrations) {
  assert.ok(script.slice(script.indexOf('PREVIEW_MIGRATIONS=('), script.indexOf('CONCURRENT_INDEX_MIGRATIONS=(')).includes(`"infra/aws/database/migrations/${name}.sql"`), `${name} is previewed`)
}
// After apply: checked in the catalog only (pg_proc, pg_roles, pg_trigger), never member rows.
for (const [name, count] of [
  ['REFRESH_POSTS_FIXED', 1], ['ON_PROFILE_FIXED', 1], ['SEARCH_APP_EXECUTE', 1], ['SEARCH_TRIGGERS', 3],
  ['JOB_CLOSING_SOON', 1], ['TRAINING_TABLE', 1], ['COURSE_COLUMNS', 4], ['COURSE_CHECKS', 4], ['TAG_LIMIT', 1],
  ['STAFF_ONLY_INDEX', 1], ['COURSE_SEARCH_HIDES', 1], ['COURSE_TRIGGER', 1], ['TRAINING_APP_ACCESS', 1],
]) {
  assert.ok(script.includes(`[[ "$${name}" == "${count}" ]]`), `${name} is checked after apply`)
}
const afterApply = script.slice(script.indexOf('# Checks after apply'), script.indexOf('echo "JANUARY_MIGRATION_APPLY_VERIFIED=true"'))
for (const query of afterApply.matchAll(/read_count "([^"]+)"/g)) {
  assert.match(query[1], /\bFROM (pg_proc|pg_roles|pg_trigger|pg_enum|pg_class|pg_attribute|pg_constraint)\b/, `after-apply check reads the catalog only: ${query[1].slice(0, 60)}`)
  assert.doesNotMatch(query[1], /FROM public\./, 'no after-apply check reads a member table')
}

// The sizing lines are counts only, read before any preview or apply.
assert.match(script, /SIZING_COURSES="\$\(read_count "SELECT count\(\*\)::bigint FROM public\.learning_courses"\)"/)
assert.match(script, /SIZING_ORG_POSTS="\$\(read_count "SELECT count\(\*\)::bigint FROM public\.posts WHERE company_id IS NOT NULL AND post_type <> 'repost'"\)"/)
// The after-apply checks look for the fixed definitions, not merely for the functions.
assert.ok(afterApply.includes("LIKE '%case when p.company_id is null then author.full_name end, c.name%'"), 'search_refresh_posts is checked for the fix')
assert.ok(afterApply.includes("NOT LIKE '%concat_ws('' '', author.full_name, c.name)%'"), 'search_refresh_posts is checked for the old line being gone')
assert.ok(afterApply.includes("LIKE '%where author_id = new.id and company_id is null and deleted_at is null%'"), 'search_on_profile is checked for the fix')
assert.ok(afterApply.includes("has_function_privilege(r.oid, 'public.search_refresh_posts(uuid[])', 'EXECUTE')"), 'the app role can still run the refresh')

// 0130 exactly as reviewed: 0085's two definitions with one change each, and the re-index of organization posts.
// Nothing else in either function differs from 0085 (no later migration redefines them), no row of a member table is
// rewritten, nothing is dropped.
const sql = fs.readFileSync('infra/aws/database/migrations/0130_search_org_posts_without_writer.sql', 'utf8')
const round = fs.readFileSync('infra/aws/database/migrations/0085_algorithms_round_g_release_2.sql', 'utf8')
const definitionIn = (text, head) => {
  const found = statementsOf(text).map(norm).filter((statement) => statement.startsWith(head))
  assert.equal(found.length, 1, `exactly one ${head}`)
  return found[0]
}
const REFRESH = 'create or replace function public.search_refresh_posts(ids uuid[])'
const ON_PROFILE = 'create or replace function public.search_on_profile()'
const before = { refresh: definitionIn(round, REFRESH), onProfile: definitionIn(round, ON_PROFILE) }
const fixed = {
  refresh: before.refresh.replace("concat_ws(' ', author.full_name, c.name)", "concat_ws(' ', case when p.company_id is null then author.full_name end, c.name)"),
  onProfile: before.onProfile.replace('where author_id = new.id and deleted_at is null', 'where author_id = new.id and company_id is null and deleted_at is null'),
}
assert.notEqual(fixed.refresh, before.refresh, "0085 indexes the author's name for every post")
assert.notEqual(fixed.onProfile, before.onProfile, "0085 re-indexes every post of a renamed member")
assert.deepEqual(statementsOf(sql).map(norm), [
  fixed.refresh,
  fixed.onProfile,
  "select public.search_refresh_posts(array(select id from public.posts where company_id is not null and post_type <> 'repost'));",
])
// The organization's name is still indexed and shown for its posts; only the writer's name leaves the index.
assert.match(fixed.refresh, /coalesce\(coalesce\(c\.name, author\.full_name\), ''\)/)
assert.equal(fixed.refresh.match(/author\.full_name/g)?.length, 2, "the author's name appears only in display_name's fallback and the personal-post case")
// No later migration redefines either function (0130 starts from 0085's).
for (const file of readdirSync('infra/aws/database/migrations').filter((f) => f.endsWith('.sql') && f >= '0086' && !f.startsWith('0130'))) {
  const text = fs.readFileSync(`infra/aws/database/migrations/${file}`, 'utf8')
  assert.doesNotMatch(text, /function\s+public\.search_refresh_posts\b|function\s+public\.search_on_profile\b/, `${file} does not redefine the functions 0130 replaces`)
}
assert.doesNotMatch(statementsOf(sql).join('\n'), /\bupdate\s+public\.|\bdelete\s+from\b|\btruncate\b|\bdrop\b|\balter\s+table\b|\bgrant\b|\brevoke\b/i, '0130 rewrites no member rows, changes no table and drops nothing')
assert.doesNotMatch(sql, /[^\x00-\x7f]/, '0130 is plain ASCII for the Data API')

// 0133 exactly as reviewed: one enum value, nothing else.
const jobSql = fs.readFileSync('infra/aws/database/migrations/0133_job_closing_soon_notification_type.sql', 'utf8')
assert.deepEqual(statementsOf(jobSql).map(norm), ["alter type public.network_notification_type add value if not exists 'job_closing_soon';"])
assert.doesNotMatch(jobSql, /[^\x00-\x7f]/, '0133 is plain ASCII for the Data API')

// 0134: additive only. The course search function and trigger are 0085's with staff_only added and nothing else (no
// later migration redefines them), no constraint is dropped, and 0016's learning_courses_audience_check (the 30-tag
// limit) keeps its name and rule: the new audience check has its own name.
const trainingSql = fs.readFileSync('infra/aws/database/migrations/0134_company_private_training.sql', 'utf8')
assert.doesNotMatch(trainingSql, /[^\x00-\x7f]/, '0134 is plain ASCII for the Data API')
const trainingStatements = statementsOf(trainingSql)
assert.doesNotMatch(trainingStatements.join('\n'), /\bdrop\b|\btruncate\b|\bdelete\s+from\b|\bupdate\s+public\.|\bgrant\b|\brevoke\b/i, '0134 drops, deletes, rewrites and grants nothing')
assert.doesNotMatch(trainingStatements.join('\n'), /constraint\s+learning_courses_audience_check\b/i, "0134 never touches 0016's learning_courses_audience_check")
assert.match(trainingStatements.join('\n'), /constraint\s+learning_courses_audience_answer_check\b/i)
const COURSES = 'create or replace function public.search_refresh_courses(ids uuid[])'
const COURSE_TRIGGER = 'create or replace trigger search_learning_courses'
const courseBefore = { refresh: definitionIn(round, COURSES), trigger: definitionIn(round, COURSE_TRIGGER) }
const courseAfter = { refresh: definitionIn(trainingSql, COURSES), trigger: definitionIn(trainingSql, COURSE_TRIGGER) }
assert.equal(courseAfter.trigger, courseBefore.trigger.replace(', company_id on public.learning_courses', ', company_id, staff_only on public.learning_courses'), 'the trigger also watches staff_only')
assert.notEqual(courseAfter.refresh, courseBefore.refresh)
assert.equal(courseAfter.refresh.replace('and not lc.staff_only ', ''), courseBefore.refresh, 'the course search only adds "and not lc.staff_only"')
for (const file of readdirSync('infra/aws/database/migrations').filter((f) => f.endsWith('.sql') && f >= '0086' && !f.startsWith('0134'))) {
  const text = fs.readFileSync(`infra/aws/database/migrations/${file}`, 'utf8')
  assert.doesNotMatch(text, /function\s+public\.search_refresh_courses\b|trigger\s+search_learning_courses\b/, `${file} does not redefine the course search 0134 replaces`)
}

// 0135 (owner, 30 Dec): only adds a switch column (default off), the free-seat table and a nullable enrollment link.
// It touches no existing row, function, trigger or constraint, never carries an order, price or earning, and the
// runner checks every new object after apply.
const includedSql = fs.readFileSync('infra/aws/database/migrations/0135_private_training_included_courses.sql', 'utf8')
assert.doesNotMatch(includedSql, /[^\x00-\x7f]/, '0135 is plain ASCII for the Data API')
const includedStatements = statementsOf(includedSql)
assert.equal(includedStatements.length, 8, '0135 holds the eight reviewed statements')
assert.doesNotMatch(includedStatements.join('\n'), /\bdrop\b|\btruncate\b|\bdelete\s+from\b|\bupdate\s+public\.|\bgrant\b|\brevoke\b|\bfunction\b|\btrigger\b|\breplace\b/i, '0135 drops, rewrites, grants and replaces nothing')
assert.doesNotMatch(includedStatements.join('\n'), /\b(order_id|price\w*|amount\w*|earnings?|invoice\w*)\b/i, 'a free seat carries no order, price or earning')
assert.deepEqual(includedStatements.map((statement) => norm(statement).split(' ').slice(0, 7).join(' ')), [
  'alter table public.company_private_training add column if not',
  'create table if not exists public.company_training_included_seats (',
  'create unique index if not exists company_training_included_seats_assigned_key',
  'create unique index if not exists company_training_included_seats_enrollment_key',
  'create index if not exists company_training_included_seats_company_idx on',
  'create index if not exists company_training_included_seats_learner_idx on',
  'alter table public.learning_enrollments add column if not',
  'create index if not exists learning_enrollments_company_included_seat_idx on',
])
assert.match(norm(includedStatements[0]), /add column if not exists includes_platform_courses boolean not null default false;$/)
assert.match(norm(includedStatements[6]), /add column if not exists company_included_seat_id uuid references public\.company_training_included_seats\(id\) on delete set null;$/)
for (const name of ['INCLUDED_SWITCH', 'INCLUDED_TABLE', 'INCLUDED_CHECKS', 'INCLUDED_INDEXES', 'INCLUDED_LINK', 'INCLUDED_APP_ACCESS']) {
  assert.match(script, new RegExp(`\\[\\[ "\\$${name}" == "\\d" \\]\\] \\|\\| \\{`), `the runner checks ${name} after apply`)
}
assert.ok(script.indexOf('INCLUDED_APP_ACCESS') < script.indexOf('echo "JANUARY_MIGRATION_APPLY_VERIFIED=true"'), '0135 is checked before apply is reported')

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
const plan = script.slice(script.indexOf('if [[ "$ACTION" == "plan" ]]; then'), script.indexOf('echo "JANUARY_MIGRATION_PLAN_ONLY_NO_APPLY"'))
assert.ok(plan.length > 0, 'the plan preview is present')
assert.match(plan, /rollback_transaction "\$PREVIEW_TX"/)
assert.doesNotMatch(plan, /commit-transaction|sea_n_shore_applied_migrations/, 'the preview never commits')

// Evidence: each path prints its own last line, and the workflow requires only that line for the run's action.
const lastEcho = (text) => [...text.matchAll(/^\s*echo "(JANUARY_MIGRATION_[A-Z_]+(?:=true)?)"$/gm)].at(-1)?.[1]
const nothingPending = script.slice(script.indexOf('if [[ "${#PENDING[@]}" -eq 0 ]]; then'), script.indexOf('if [[ "$ACTION" == "plan" ]]; then'))
assert.equal(lastEcho(nothingPending), 'JANUARY_MIGRATION_ALREADY_APPLIED=true')
assert.equal(lastEcho(script.slice(0, script.indexOf('[[ "$(bash scripts/aws/branch-head.sh'))), 'JANUARY_MIGRATION_PLAN_ONLY_NO_APPLY')
assert.equal(lastEcho(script), 'JANUARY_MIGRATION_APPLY_VERIFIED=true')
const evidence = workflow.slice(workflow.indexOf('# evidence:begin'), workflow.indexOf('# evidence:end'))
  .split('\n').filter((line) => !line.trim().startsWith('#')).join('\n')
assert.match(evidence, /grep -q "\$EVIDENCE"/, 'the evidence check is present')
assert.doesNotMatch(evidence, /PLAN_VERIFIED/, 'the evidence check never requires the plan-only PLAN_VERIFIED line')
assert.match(evidence, /\^JANUARY_MIGRATION_PLAN_ONLY_NO_APPLY\$/)
assert.match(evidence, /\^JANUARY_MIGRATION_APPLY_VERIFIED=true\$/)
assert.match(evidence, /\^JANUARY_MIGRATION_ALREADY_APPLIED=true\$/)

assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
assert.match(workflow, /Guard migration against a moved branch/)
assert.match(workflow, /environment:\s*staging/)
assert.match(workflow, /environment: staging-apply/)
assert.match(workflow, /bash scripts\/aws\/arm-commit-guard\.sh/)
assert.match(workflow, /JANUARY_MIGRATION_EXPECTED_SHA/)
assert.match(workflow, /JANUARY_MIGRATION_ACTION/)
assert.match(workflow, /I_APPROVE_JANUARY_STAGING_MIGRATION/)
assert.match(workflow, /bash scripts\/aws\/january-migration\.sh/)
assert.match(workflow, /trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM/)

console.log('JANUARY_MIGRATION_CONTRACT_VERIFIED=true')
