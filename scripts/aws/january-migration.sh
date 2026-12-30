#!/usr/bin/env bash
# Applies the January migration to the staging Aurora cluster through the RDS Data API, four files in one arm
# (owner, 29 Dec 2026; 0135 added 30 Dec):
#   0130 search: an organization's posts are no longer found by the name of the member who wrote them (#878);
#   0133 job posting: the job_closing_soon notification type (#922);
#   0134 company private training: its settings table and the staff-only course columns (#923);
#   0135 company private training: free seats for our own public courses (switch, free-seat table, enrollment link).
# Copied from the 0130 runner (search-org-posts-migration.sh, which it replaces); the file list, the prerequisites, the
# sizing lines and the checks after apply differ. None of the four needs an approved exception: 0130 replaces two
# functions (create or replace, as 0085 created them) and re-indexes organization posts through one of them; 0133 adds
# one enum value; 0134 adds a table, columns with defaults, checks that ride on their new columns, one partial index,
# and replaces the course search function and its trigger (0085's definitions plus staff_only); 0135 adds one column with
# a default, one table with its checks and indexes, and one nullable enrollment column with its index. The only existing rows
# written are the derived search index rows (public.search_documents) of organization posts.
# Each file is split on "-- statement-breakpoint", checked against the additive-only rules (plus any statement listed
# word for word in APPROVED below), and applied in its own transaction under an advisory lock. Every file is
# idempotent; a ledger row records each applied file.
#
# A plan run previews the pending files in a transaction that is always rolled back.
# Evidence lines (the workflow reads only the last line of each path):
#   nothing pending  -> JANUARY_MIGRATION_ALREADY_APPLIED=true
#   plan             -> JANUARY_MIGRATION_PLAN_VERIFIED=true, then JANUARY_MIGRATION_PLAN_ONLY_NO_APPLY
#   migrate-once     -> JANUARY_MIGRATION_APPLY_VERIFIED=true
#
# Concurrent-index step (Round DB): a file listed in CONCURRENT_INDEX_MIGRATIONS holds exactly one
# "create index concurrently if not exists <name> on public.<table> (...)" and nothing else. It runs outside any
# transaction (CONCURRENTLY refuses one), so a plan run reports it instead of previewing it. On apply, an index of
# that name left INVALID by an earlier interrupted build is dropped first; after the build the index must be valid
# and ready, or it is dropped again and the run fails. Only then is the ledger row written.
set -euo pipefail
umask 077
export AWS_PAGER=""

EXPECTED_ACCOUNT="310356785722"
AWS_REGION="${AWS_REGION:-ap-south-1}"
CLUSTER_ID="sea-n-shore-staging-aurora"
DATABASE_NAME="sea_n_shore"
ACTION_FILE="scripts/aws/january-migration-action.txt"
MIGRATIONS=(
  "infra/aws/database/migrations/0130_search_org_posts_without_writer.sql"
  "infra/aws/database/migrations/0133_job_closing_soon_notification_type.sql"
  "infra/aws/database/migrations/0134_company_private_training.sql"
  "infra/aws/database/migrations/0135_private_training_included_courses.sql"
)
# Files the plan run previews in a rolled-back transaction. Leave out a file whose new enum values a later file in
# the same preview uses (Postgres refuses a new enum value inside the transaction that added it).
# 0130 writes public.search_documents, which triggers write on every post insert and edit (search_posts), so a member's
# post can wait on a row this transaction holds; 0134 alters public.learning_courses, which every course page reads.
# No statement waits longer than this for a lock (the run fails instead and can be rerun), so each transaction stays
# short and members never queue behind it for long.
LOCK_TIMEOUT='2s'

# 0133's new enum value is used by no later file here, so all four are previewed together.
PREVIEW_MIGRATIONS=(
  "infra/aws/database/migrations/0130_search_org_posts_without_writer.sql"
  "infra/aws/database/migrations/0133_job_closing_soon_notification_type.sql"
  "infra/aws/database/migrations/0134_company_private_training.sql"
  "infra/aws/database/migrations/0135_private_training_included_courses.sql"
)
# Files that each hold one CREATE INDEX CONCURRENTLY (the concurrent-index step above). Never previewed.
CONCURRENT_INDEX_MIGRATIONS=(

)
is_concurrent_index() { local file; for file in "${CONCURRENT_INDEX_MIGRATIONS[@]}"; do [[ "$file" == "$1" ]] && return 0; done; return 1; }

[[ "${JANUARY_MIGRATION_EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || {
  echo "JANUARY_MIGRATION_EXPECTED_SHA must be an exact commit SHA." >&2
  exit 1
}
[[ "$(git rev-parse HEAD)" == "$JANUARY_MIGRATION_EXPECTED_SHA" ]] || { echo "Checkout is not the expected commit; refusing migration." >&2; exit 1; }
[[ "$(git remote get-url origin)" == "https://github.com/adityaps70/SEA-N-SHORE-CODEX.git" ]] || { echo "Checkout is not the Sea N Shore repository; refusing migration." >&2; exit 1; }
git diff --quiet HEAD -- "${MIGRATIONS[@]}" "$0" "$ACTION_FILE" || { echo "Migration files differ from the commit; refusing migration." >&2; exit 1; }
[[ "$(aws sts get-caller-identity --query Account --output text)" == "$EXPECTED_ACCOUNT" ]] || { echo "Unexpected AWS account; refusing migration." >&2; exit 1; }

ACTION="$(cut -d' ' -f1 < "$ACTION_FILE" | tr -d '[:space:]')"
# A manual "migrate-once" dispatch (already checked by the workflow: exact SHA + confirmation phrase)
# overrides the committed plan switch, so no execute/rearm commits are needed.
if [[ -n "${JANUARY_MIGRATION_ACTION:-}" ]]; then
  ACTION="$(tr -d '[:space:]' <<<"$JANUARY_MIGRATION_ACTION")"
fi
case "$ACTION" in
  plan|migrate-once) ;;
  *) echo "Unsupported January migration action: $ACTION" >&2; exit 1 ;;
esac

validate_sql() {
  python3 - "$1" "$2" <<'PY'
import re, sys
path, kind = sys.argv[1], sys.argv[2]
sql = open(path, encoding='utf-8').read().strip()
parts = [p.strip() for p in re.split(r'^\s*-- statement-breakpoint\s*$', sql, flags=re.M) if p.strip()]
if not parts:
    raise SystemExit(f'no statements in {path}')
def norm(text):
    return ' '.join(text.split())
if kind == 'concurrent':
    codes = [norm('\n'.join(l for l in p.splitlines() if not l.lstrip().startswith('--'))) for p in parts]
    codes = [c for c in codes if c]
    shape = re.compile(r'^create index concurrently if not exists [a-z_][a-z0-9_]{0,62} on public\.[a-z_][a-z0-9_]* (using btree )?\([^;]+\)( where [^;]+)?;$', re.I)
    if len(codes) != 1 or not shape.match(codes[0]):
        raise SystemExit(f'January migration {path} must hold exactly one "create index concurrently if not exists <name> on public.<table> (...)"')
    if re.search(r'\b(drop|truncate|delete|update|alter|grant|revoke|security\s+definer|unique)\b', codes[0], re.I):
        raise SystemExit(f'January migration {path} concurrent index contains forbidden SQL')
    print(f'JANUARY_MIGRATION_SQL_GUARD=CONCURRENT_INDEX file={path} statements=1')
    raise SystemExit(0)
# The only statements allowed to relax a rule or rewrite rows, word for word. Each needs the owner's approval and
# the same entry in the contract test's APPROVED list. 0130, 0133, 0134 and 0135 need none.
ALLOWED = {norm(s) for s in [
]}
for index, statement in enumerate(parts):
    code = '\n'.join(line for line in statement.splitlines() if not line.lstrip().startswith('--')).strip()
    if not code:
        continue
    if norm(code) in ALLOWED:
        continue
    if re.search(r'\b(drop\s+(table|column|type|schema|index|function|trigger|constraint)|drop\s+not\s+null|truncate|delete\s+from|update\s+public\.|alter\s+column\s+\w+\s+type)\b', code, re.I):
        raise SystemExit(f'January migration {path} statement {index + 1} contains forbidden destructive SQL')
    if re.search(r'\bsecurity\s+definer\b', code, re.I):
        raise SystemExit(f'January migration {path} statement {index + 1} uses SECURITY DEFINER')
    if re.search(r'\bconcurrently\b', code, re.I):
        raise SystemExit(f'January migration {path} statement {index + 1} is not transaction-safe')
    if not code.rstrip().endswith(';'):
        raise SystemExit(f'January migration {path} statement {index + 1} is missing a semicolon')
print(f'JANUARY_MIGRATION_SQL_GUARD=ADDITIVE file={path} statements={len(parts)}')
PY
}

for migration in "${MIGRATIONS[@]}"; do
  [[ -f "$migration" ]] || { echo "Missing migration $migration" >&2; exit 1; }
  if is_concurrent_index "$migration"; then validate_sql "$migration" concurrent; else validate_sql "$migration" plain; fi
  echo "JANUARY_MIGRATION_SHA256 $(basename "$migration")=$(sha256sum "$migration" | cut -d' ' -f1)"
done

CLUSTER_JSON="$(aws rds describe-db-clusters --region "$AWS_REGION" --db-cluster-identifier "$CLUSTER_ID" --output json)"
CLUSTER_ARN="$(jq -r '.DBClusters[0].DBClusterArn // empty' <<<"$CLUSTER_JSON")"
SECRET_ARN="$(jq -r '.DBClusters[0].MasterUserSecret.SecretArn // empty' <<<"$CLUSTER_JSON")"
# Each refusal names its reason (no ARNs or secrets are printed).
CLUSTER_STATUS="$(jq -r '.DBClusters[0].Status // empty' <<<"$CLUSTER_JSON")"
[[ "$CLUSTER_STATUS" == "available" ]] || { echo "Aurora cluster status is '$CLUSTER_STATUS', not available; refusing migration." >&2; exit 1; }
[[ "$(jq -r '.DBClusters[0].HttpEndpointEnabled // false' <<<"$CLUSTER_JSON")" == "true" ]] || { echo "Aurora Data API is not enabled; refusing migration." >&2; exit 1; }
[[ "$CLUSTER_ARN" == "arn:aws:rds:ap-south-1:310356785722:cluster:sea-n-shore-staging-aurora" ]] || { echo "Unexpected Aurora cluster; refusing migration." >&2; exit 1; }
[[ "$SECRET_ARN" == arn:aws:secretsmanager:ap-south-1:310356785722:secret:rds\!cluster-* ]] || { echo "Aurora master secret is not the managed rds!cluster secret; refusing migration." >&2; exit 1; }

data_api() {
  aws rds-data execute-statement --region "$AWS_REGION" --resource-arn "$CLUSTER_ARN" --secret-arn "$SECRET_ARN" --database "$DATABASE_NAME" "$@"
}
read_count() { data_api --sql "$1" --output json | jq -r '.records[0][0].longValue'; }
read_text() { data_api --sql "$1" --output json | jq -r '.records[0][0].stringValue // empty'; }
begin_transaction() { aws rds-data begin-transaction --region "$AWS_REGION" --resource-arn "$CLUSTER_ARN" --secret-arn "$SECRET_ARN" --database "$DATABASE_NAME" --query transactionId --output text; }
rollback_transaction() { aws rds-data rollback-transaction --region "$AWS_REGION" --resource-arn "$CLUSTER_ARN" --secret-arn "$SECRET_ARN" --transaction-id "$1" >/dev/null 2>&1 || true; }

statements_b64() {
  python3 - "$1" <<'PY'
import base64, re, sys
sql = open(sys.argv[1], encoding='utf-8').read().strip()
for part in [p.strip() for p in re.split(r'^\s*-- statement-breakpoint\s*$', sql, flags=re.M) if p.strip()]:
    code = '\n'.join(line for line in part.splitlines() if not line.lstrip().startswith('--')).strip()
    if code:
        print(base64.b64encode(part.encode()).decode())
PY
}

# The index name and table of a concurrent-index file (already checked by validate_sql).
concurrent_index_parts() {
  python3 - "$1" <<'PY'
import re, sys
text = ' '.join(l for l in open(sys.argv[1], encoding='utf-8').read().splitlines() if not l.lstrip().startswith('--'))
m = re.search(r'create\s+index\s+concurrently\s+if\s+not\s+exists\s+([a-z_][a-z0-9_]*)\s+on\s+public\.([a-z_][a-z0-9_]*)', text, re.I)
print(m.group(1).lower(), m.group(2).lower())
PY
}
# absent, valid (valid and ready) or invalid.
index_state() {
  local state
  state="$(read_text "SELECT CASE WHEN i.indisvalid AND i.indisready THEN 'valid' ELSE 'invalid' END FROM pg_index i WHERE i.indexrelid = to_regclass('public.$1')")"
  printf '%s\n' "${state:-absent}"
}

# Prerequisites: every earlier file through 0132 in the ledger (so 0016, 0066, 0085 and the notification type are all
# there), then the objects these files build on, in the catalog.
LEDGER_EXISTS="$(read_count "SELECT count(*)::bigint FROM information_schema.tables WHERE table_schema='public' AND table_name='sea_n_shore_applied_migrations'")"
[[ "$LEDGER_EXISTS" == "1" ]] || { echo "The migration ledger is missing; refusing migration." >&2; exit 1; }
already_applied() { [[ "$(read_count "SELECT count(*)::bigint FROM public.sea_n_shore_applied_migrations WHERE name='$1'")" == "1" ]]; }
for prerequisite in 0085_algorithms_round_g_release_2 0132_promo_free_codes; do
  already_applied "$prerequisite" || { echo "Migration $prerequisite is not applied yet; refusing migration." >&2; exit 1; }
done
PREREQUISITE_TABLES="$(read_count "SELECT count(*)::bigint FROM pg_class WHERE oid IN (to_regclass('public.search_documents'), to_regclass('public.learning_courses'), to_regclass('public.companies'), to_regclass('public.profiles'))")"
[[ "$PREREQUISITE_TABLES" == "4" ]] || { echo "Expected search_documents, learning_courses, companies and profiles, found $PREREQUISITE_TABLES; refusing migration." >&2; exit 1; }
PREREQUISITE_FUNCTIONS="$(read_count "SELECT count(*)::bigint FROM pg_proc WHERE oid IN (to_regprocedure('public.search_refresh_posts(uuid[])'), to_regprocedure('public.search_on_profile()'), to_regprocedure('public.search_refresh_courses(uuid[])'), to_regprocedure('public.search_on_course()'))")"
[[ "$PREREQUISITE_FUNCTIONS" == "4" ]] || { echo "Expected the post and course search functions (0085), found $PREREQUISITE_FUNCTIONS; refusing migration." >&2; exit 1; }
PREREQUISITE_TYPE="$(read_count "SELECT count(*)::bigint FROM pg_type WHERE oid = to_regtype('public.network_notification_type')")"
[[ "$PREREQUISITE_TYPE" == "1" ]] || { echo "Expected public.network_notification_type, found $PREREQUISITE_TYPE; refusing migration." >&2; exit 1; }
APP_ROLE="$(read_count "SELECT count(*)::bigint FROM pg_roles WHERE rolname = 'sea_n_shore_app'")"
[[ "$APP_ROLE" == "1" ]] || { echo "The app database role (0066) is missing; refusing migration." >&2; exit 1; }

PENDING=()
for migration in "${MIGRATIONS[@]}"; do
  name="$(basename "$migration" .sql)"
  if already_applied "$name"; then
    echo "JANUARY_MIGRATION_ALREADY_APPLIED $name"
  else
    echo "JANUARY_MIGRATION_PENDING $name"
    PENDING+=("$migration")
  fi
done

if [[ "${#PENDING[@]}" -eq 0 ]]; then
  echo "JANUARY_MIGRATION_ALREADY_APPLIED=true"
  exit 0
fi

# Sizing (counts only, no member data): the organization posts the re-index rewrites in search_documents, and the
# courses 0134 adds columns to.
SIZING_ORG_POSTS="$(read_count "SELECT count(*)::bigint FROM public.posts WHERE company_id IS NOT NULL AND post_type <> 'repost'")"
SIZING_COURSES="$(read_count "SELECT count(*)::bigint FROM public.learning_courses")"
echo "JANUARY_MIGRATION_SIZING org_posts=$SIZING_ORG_POSTS courses=$SIZING_COURSES"

if [[ "$ACTION" == "plan" ]]; then
  # Preview the pending files against the real schema in a transaction that is always rolled back.
  PREVIEW_B64=()
  for migration in "${PENDING[@]}"; do
    for preview in "${PREVIEW_MIGRATIONS[@]}"; do
      [[ "$migration" == "$preview" ]] || continue
      mapfile -t FILE_B64 < <(statements_b64 "$migration")
      PREVIEW_B64+=("${FILE_B64[@]}")
    done
  done
  # A concurrent index cannot run in a transaction: report its table and current state instead (counts only).
  for migration in "${PENDING[@]}"; do
    is_concurrent_index "$migration" || continue
    read -r INDEX TABLE < <(concurrent_index_parts "$migration")
    [[ "$(read_count "SELECT count(*)::bigint FROM pg_class WHERE oid = to_regclass('public.$TABLE')")" == "1" ]] || { echo "Table public.$TABLE does not exist; refusing migration." >&2; exit 1; }
    ROWS="$(read_count "SELECT greatest(reltuples, 0)::bigint FROM pg_class WHERE oid = to_regclass('public.$TABLE')")"
    echo "JANUARY_MIGRATION_CONCURRENT_INDEX_PLAN index=$INDEX table=$TABLE state=$(index_state "$INDEX") rows_estimate=$ROWS (built outside a transaction on apply)"
  done
  if [[ "${#PREVIEW_B64[@]}" -ge 1 ]]; then
    PREVIEW_TX="$(begin_transaction)"
    [[ -n "$PREVIEW_TX" ]]
    trap 'rollback_transaction "$PREVIEW_TX"' EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM
    # Wait at most LOCK_TIMEOUT for each lock, so a long transaction elsewhere makes this run fail (and be rerun)
    # instead of queueing members' posts behind it.
    data_api --transaction-id "$PREVIEW_TX" --sql "SET LOCAL lock_timeout = '$LOCK_TIMEOUT'" >/dev/null
    for encoded in "${PREVIEW_B64[@]}"; do
      data_api --transaction-id "$PREVIEW_TX" --sql "$(printf '%s' "$encoded" | base64 --decode)" >/dev/null
    done
    rollback_transaction "$PREVIEW_TX"
    trap - EXIT
  fi
  echo "JANUARY_MIGRATION_PREVIEW statements=${#PREVIEW_B64[@]} (rolled back)"
  echo "JANUARY_MIGRATION_PLAN_VERIFIED=true"
  echo "JANUARY_MIGRATION_PLAN_ONLY_NO_APPLY"
  exit 0
fi

[[ "$(bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1 | cut -f1)" == "$JANUARY_MIGRATION_EXPECTED_SHA" ]] || { echo "The feature branch has moved past the approved commit; refusing migration." >&2; exit 1; }

apply_migration_file() {
  local migration="$1"
  local name digest tx_id committed
  name="$(basename "$migration" .sql)"
  digest="$(sha256sum "$migration" | cut -d' ' -f1)"
  mapfile -t STATEMENT_B64 < <(statements_b64 "$migration")
  [[ "${#STATEMENT_B64[@]}" -ge 1 ]]

  tx_id="$(begin_transaction)"
  [[ -n "$tx_id" ]]
  committed=false
  rollback_current_transaction() {
    if [[ "$committed" != true && -n "${tx_id:-}" ]]; then
      rollback_transaction "$tx_id"
    fi
  }
  trap rollback_current_transaction RETURN

  data_api --transaction-id "$tx_id" --sql "SELECT pg_advisory_xact_lock(hashtext('sea-n-shore-january-$name')::bigint)" >/dev/null
  # As in the preview: never queue members' posts behind this transaction for longer than LOCK_TIMEOUT.
  data_api --transaction-id "$tx_id" --sql "SET LOCAL lock_timeout = '$LOCK_TIMEOUT'" >/dev/null
  for encoded in "${STATEMENT_B64[@]}"; do
    SQL="$(printf '%s' "$encoded" | base64 --decode)"
    data_api --transaction-id "$tx_id" --sql "$SQL" >/dev/null
  done
  data_api --transaction-id "$tx_id" --sql "INSERT INTO public.sea_n_shore_applied_migrations (name, sha256, git_sha) VALUES ('$name', '$digest', '$JANUARY_MIGRATION_EXPECTED_SHA') ON CONFLICT (name) DO NOTHING" >/dev/null

  aws rds-data commit-transaction --region "$AWS_REGION" --resource-arn "$CLUSTER_ARN" --secret-arn "$SECRET_ARN" --transaction-id "$tx_id" >/dev/null
  committed=true
  trap - RETURN
  echo "JANUARY_MIGRATION_APPLIED $name"
}

# The concurrent-index step. Outside any transaction; the Data API call returns after 45 s at most while the build
# continues on the server, so the catalog is the evidence: valid and ready, or dropped and the run fails.
apply_concurrent_index_file() {
  local migration="$1"
  local name digest index table sql state output building
  name="$(basename "$migration" .sql)"
  digest="$(sha256sum "$migration" | cut -d' ' -f1)"
  read -r index table < <(concurrent_index_parts "$migration")
  mapfile -t STATEMENT_B64 < <(statements_b64 "$migration")
  [[ "${#STATEMENT_B64[@]}" -eq 1 ]] || { echo "$name must hold exactly one statement." >&2; exit 1; }
  sql="$(printf '%s' "${STATEMENT_B64[0]}" | base64 --decode)"

  state="$(index_state "$index")"
  if [[ "$state" == "invalid" ]]; then
    data_api --sql "DROP INDEX CONCURRENTLY IF EXISTS public.$index" >/dev/null
    echo "JANUARY_MIGRATION_CONCURRENT_INDEX_INVALID_DROPPED index=$index (left by an earlier interrupted build)"
  fi
  if ! output="$(data_api --continue-after-timeout --sql "$sql" 2>&1 >/dev/null)"; then
    echo "JANUARY_MIGRATION_CONCURRENT_INDEX_CALL $(grep -oE 'An error occurred \([A-Za-z]+\)' <<<"$output" | head -1 || echo 'failed') (checking the catalog)"
  fi
  for attempt in $(seq 1 180); do
    building="$(read_count "SELECT count(*)::bigint FROM pg_stat_progress_create_index WHERE relid = to_regclass('public.$table')")"
    [[ "$building" == "0" ]] && break
    sleep 5
  done
  [[ "$building" == "0" ]] || { echo "The $index build is still running after 15 minutes; refusing to record it." >&2; exit 1; }
  state="$(index_state "$index")"
  case "$state" in
    valid) ;;
    invalid)
      data_api --sql "DROP INDEX CONCURRENTLY IF EXISTS public.$index" >/dev/null
      echo "JANUARY_MIGRATION_CONCURRENT_INDEX_INVALID_DROPPED index=$index" >&2
      echo "The $index build left an INVALID index; it was dropped. Refusing migration." >&2
      exit 1 ;;
    *) echo "The $index index was not created; refusing migration." >&2; exit 1 ;;
  esac
  data_api --sql "INSERT INTO public.sea_n_shore_applied_migrations (name, sha256, git_sha) VALUES ('$name', '$digest', '$JANUARY_MIGRATION_EXPECTED_SHA') ON CONFLICT (name) DO NOTHING" >/dev/null
  echo "JANUARY_MIGRATION_CONCURRENT_INDEX_VALID index=$index table=$table"
  echo "JANUARY_MIGRATION_APPLIED $name"
}

for migration in "${PENDING[@]}"; do
  if is_concurrent_index "$migration"; then
    apply_concurrent_index_file "$migration"
  else
    apply_migration_file "$migration"
  fi
done

for migration in "${MIGRATIONS[@]}"; do
  name="$(basename "$migration" .sql)"
  already_applied "$name" || { echo "Ledger is missing $name after apply." >&2; exit 1; }
done

# Checks after apply (catalog only, never member rows): public.search_refresh_posts indexes the author's name only for
# a post without company_id, public.search_on_profile re-indexes only a member's own posts on a name change, the app
# role can still execute the function its writes run through, and the three triggers that call them are still there.
REFRESH_POSTS_FIXED="$(read_count "SELECT count(*)::bigint FROM pg_proc WHERE oid = to_regprocedure('public.search_refresh_posts(uuid[])') AND pg_get_functiondef(oid) LIKE '%case when p.company_id is null then author.full_name end, c.name%' AND pg_get_functiondef(oid) NOT LIKE '%concat_ws('' '', author.full_name, c.name)%'")"
[[ "$REFRESH_POSTS_FIXED" == "1" ]] || { echo "Expected public.search_refresh_posts to index the author's name only for posts without company_id after apply, found $REFRESH_POSTS_FIXED." >&2; exit 1; }
ON_PROFILE_FIXED="$(read_count "SELECT count(*)::bigint FROM pg_proc WHERE oid = to_regprocedure('public.search_on_profile()') AND pg_get_functiondef(oid) LIKE '%where author_id = new.id and company_id is null and deleted_at is null%'")"
[[ "$ON_PROFILE_FIXED" == "1" ]] || { echo "Expected public.search_on_profile to re-index only a member's own posts after apply, found $ON_PROFILE_FIXED." >&2; exit 1; }
SEARCH_APP_EXECUTE="$(read_count "SELECT count(*)::bigint FROM pg_roles r WHERE r.rolname = 'sea_n_shore_app' AND has_function_privilege(r.oid, 'public.search_refresh_posts(uuid[])', 'EXECUTE') AND has_function_privilege(r.oid, 'public.search_on_profile()', 'EXECUTE')")"
[[ "$SEARCH_APP_EXECUTE" == "1" ]] || { echo "Expected the app role to execute the search functions after apply, found $SEARCH_APP_EXECUTE." >&2; exit 1; }
SEARCH_TRIGGERS="$(read_count "SELECT count(*)::bigint FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D' AND tgname IN ('search_profiles', 'search_posts', 'search_post_hashtags')")"
[[ "$SEARCH_TRIGGERS" == "3" ]] || { echo "Expected the search_profiles, search_posts and search_post_hashtags triggers after apply, found $SEARCH_TRIGGERS." >&2; exit 1; }
echo "JANUARY_MIGRATION_SCHEMA refresh_posts=$REFRESH_POSTS_FIXED on_profile=$ON_PROFILE_FIXED app_execute=$SEARCH_APP_EXECUTE triggers=$SEARCH_TRIGGERS"

# 0133: the new notification type value.
JOB_CLOSING_SOON="$(read_count "SELECT count(*)::bigint FROM pg_enum WHERE enumtypid = to_regtype('public.network_notification_type') AND enumlabel = 'job_closing_soon'")"
[[ "$JOB_CLOSING_SOON" == "1" ]] || { echo "Expected the job_closing_soon notification type after apply, found $JOB_CLOSING_SOON." >&2; exit 1; }
# 0134: the settings table, the four course columns, the three new checks plus 0016's 30-tag limit (untouched), the
# partial index, the course search function that hides staff-only courses, its trigger watching staff_only, and the
# app role's access to the new table.
TRAINING_TABLE="$(read_count "SELECT count(*)::bigint FROM pg_class WHERE oid = to_regclass('public.company_private_training')")"
[[ "$TRAINING_TABLE" == "1" ]] || { echo "Expected public.company_private_training after apply, found $TRAINING_TABLE." >&2; exit 1; }
COURSE_COLUMNS="$(read_count "SELECT count(*)::bigint FROM pg_attribute WHERE attrelid = to_regclass('public.learning_courses') AND NOT attisdropped AND attname IN ('staff_only', 'audience', 'public_review_requested_at', 'public_review_requested_by')")"
[[ "$COURSE_COLUMNS" == "4" ]] || { echo "Expected the four staff-only course columns after apply, found $COURSE_COLUMNS." >&2; exit 1; }
COURSE_CHECKS="$(read_count "SELECT count(*)::bigint FROM pg_constraint WHERE conrelid = to_regclass('public.learning_courses') AND conname IN ('learning_courses_staff_only_check', 'learning_courses_audience_answer_check', 'learning_courses_public_review_check', 'learning_courses_audience_check')")"
[[ "$COURSE_CHECKS" == "4" ]] || { echo "Expected the three new course checks and 0016's audience-tag limit after apply, found $COURSE_CHECKS." >&2; exit 1; }
TAG_LIMIT="$(read_count "SELECT count(*)::bigint FROM pg_constraint WHERE conrelid = to_regclass('public.learning_courses') AND conname = 'learning_courses_audience_check' AND pg_get_constraintdef(oid) LIKE '%cardinality(target_audience) <= 30%'")"
[[ "$TAG_LIMIT" == "1" ]] || { echo "Expected 0016's 30-tag limit unchanged after apply, found $TAG_LIMIT." >&2; exit 1; }
STAFF_ONLY_INDEX="$(read_count "SELECT count(*)::bigint FROM pg_class WHERE oid = to_regclass('public.learning_courses_staff_only_company_idx')")"
[[ "$STAFF_ONLY_INDEX" == "1" ]] || { echo "Expected the staff-only course index after apply, found $STAFF_ONLY_INDEX." >&2; exit 1; }
COURSE_SEARCH_HIDES="$(read_count "SELECT count(*)::bigint FROM pg_proc WHERE oid = to_regprocedure('public.search_refresh_courses(uuid[])') AND pg_get_functiondef(oid) LIKE '%and not lc.staff_only%'")"
[[ "$COURSE_SEARCH_HIDES" == "1" ]] || { echo "Expected the course search to hide staff-only courses after apply, found $COURSE_SEARCH_HIDES." >&2; exit 1; }
COURSE_TRIGGER="$(read_count "SELECT count(*)::bigint FROM pg_trigger WHERE NOT tgisinternal AND tgenabled <> 'D' AND tgname = 'search_learning_courses' AND tgrelid = to_regclass('public.learning_courses') AND pg_get_triggerdef(oid) LIKE '%staff_only%'")"
[[ "$COURSE_TRIGGER" == "1" ]] || { echo "Expected the course search trigger to watch staff_only after apply, found $COURSE_TRIGGER." >&2; exit 1; }
TRAINING_APP_ACCESS="$(read_count "SELECT count(*)::bigint FROM pg_roles r WHERE r.rolname = 'sea_n_shore_app' AND has_table_privilege(r.oid, 'public.company_private_training', 'SELECT') AND has_table_privilege(r.oid, 'public.company_private_training', 'INSERT') AND has_table_privilege(r.oid, 'public.company_private_training', 'UPDATE') AND has_function_privilege(r.oid, 'public.search_refresh_courses(uuid[])', 'EXECUTE')")"
[[ "$TRAINING_APP_ACCESS" == "1" ]] || { echo "Expected the app role to read and write company_private_training after apply, found $TRAINING_APP_ACCESS." >&2; exit 1; }
echo "JANUARY_MIGRATION_SCHEMA job_closing_soon=$JOB_CLOSING_SOON training_table=$TRAINING_TABLE course_columns=$COURSE_COLUMNS course_checks=$COURSE_CHECKS tag_limit=$TAG_LIMIT index=$STAFF_ONLY_INDEX course_search=$COURSE_SEARCH_HIDES course_trigger=$COURSE_TRIGGER app_access=$TRAINING_APP_ACCESS"

# 0135: the per-organization switch (default off), the free-seat table with its three checks and four indexes, the
# enrollment link column with its index, and the app role's access to the new table.
INCLUDED_SWITCH="$(read_count "SELECT count(*)::bigint FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum WHERE a.attrelid = to_regclass('public.company_private_training') AND a.attname = 'includes_platform_courses' AND NOT a.attisdropped AND a.attnotnull AND pg_get_expr(d.adbin, d.adrelid) = 'false'")"
[[ "$INCLUDED_SWITCH" == "1" ]] || { echo "Expected company_private_training.includes_platform_courses (not null, default false) after apply, found $INCLUDED_SWITCH." >&2; exit 1; }
INCLUDED_TABLE="$(read_count "SELECT count(*)::bigint FROM pg_class WHERE oid = to_regclass('public.company_training_included_seats')")"
[[ "$INCLUDED_TABLE" == "1" ]] || { echo "Expected public.company_training_included_seats after apply, found $INCLUDED_TABLE." >&2; exit 1; }
INCLUDED_CHECKS="$(read_count "SELECT count(*)::bigint FROM pg_constraint WHERE conrelid = to_regclass('public.company_training_included_seats') AND conname IN ('company_training_included_seats_status_check', 'company_training_included_seats_end_reason_check', 'company_training_included_seats_state_check')")"
[[ "$INCLUDED_CHECKS" == "3" ]] || { echo "Expected the three free-seat checks after apply, found $INCLUDED_CHECKS." >&2; exit 1; }
INCLUDED_INDEXES="$(read_count "SELECT count(*)::bigint FROM pg_class WHERE oid IN (to_regclass('public.company_training_included_seats_assigned_key'), to_regclass('public.company_training_included_seats_enrollment_key'), to_regclass('public.company_training_included_seats_company_idx'), to_regclass('public.company_training_included_seats_learner_idx'), to_regclass('public.learning_enrollments_company_included_seat_idx'))")"
[[ "$INCLUDED_INDEXES" == "5" ]] || { echo "Expected the four free-seat indexes and the enrollment link index after apply, found $INCLUDED_INDEXES." >&2; exit 1; }
INCLUDED_LINK="$(read_count "SELECT count(*)::bigint FROM pg_attribute WHERE attrelid = to_regclass('public.learning_enrollments') AND attname = 'company_included_seat_id' AND NOT attisdropped AND NOT attnotnull")"
[[ "$INCLUDED_LINK" == "1" ]] || { echo "Expected the nullable learning_enrollments.company_included_seat_id after apply, found $INCLUDED_LINK." >&2; exit 1; }
INCLUDED_APP_ACCESS="$(read_count "SELECT count(*)::bigint FROM pg_roles r WHERE r.rolname = 'sea_n_shore_app' AND has_table_privilege(r.oid, 'public.company_training_included_seats', 'SELECT') AND has_table_privilege(r.oid, 'public.company_training_included_seats', 'INSERT') AND has_table_privilege(r.oid, 'public.company_training_included_seats', 'UPDATE')")"
[[ "$INCLUDED_APP_ACCESS" == "1" ]] || { echo "Expected the app role to read and write company_training_included_seats after apply, found $INCLUDED_APP_ACCESS." >&2; exit 1; }
echo "JANUARY_MIGRATION_SCHEMA included_switch=$INCLUDED_SWITCH included_table=$INCLUDED_TABLE included_checks=$INCLUDED_CHECKS included_indexes=$INCLUDED_INDEXES enrollment_link=$INCLUDED_LINK included_app_access=$INCLUDED_APP_ACCESS"

echo "JANUARY_MIGRATION_APPLY_VERIFIED=true"
