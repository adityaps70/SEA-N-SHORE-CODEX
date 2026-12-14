#!/usr/bin/env bash
# Applies the message reports and terms acceptance migration (0123, app safety for App Store 1.2 / Google Play UGC,
# owner 13 Dec 2026) to the staging Aurora cluster through the RDS Data API. Copied from the 0121 runner
# (trial-terms-migration.sh); only the file list, the three approved statements, the prerequisites and the checks after
# apply differ.
# Each file is split on "-- statement-breakpoint", checked against the additive-only rules (plus any statement listed
# word for word in APPROVED below), and applied in its own transaction under an advisory lock. Every file is
# idempotent; a ledger row records each applied file.
#
# A plan run previews the pending files in a transaction that is always rolled back.
# Evidence lines (the workflow reads only the last line of each path):
#   nothing pending  -> MESSAGE_REPORTS_TERMS_MIGRATION_ALREADY_APPLIED=true
#   plan             -> MESSAGE_REPORTS_TERMS_MIGRATION_PLAN_VERIFIED=true, then MESSAGE_REPORTS_TERMS_MIGRATION_PLAN_ONLY_NO_APPLY
#   migrate-once     -> MESSAGE_REPORTS_TERMS_MIGRATION_APPLY_VERIFIED=true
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
ACTION_FILE="scripts/aws/message-reports-terms-migration-action.txt"
MIGRATIONS=(
  "infra/aws/database/migrations/0123_message_reports_terms_acceptance.sql"
)
# Files the plan run previews in a rolled-back transaction. Leave out a file whose new enum values a later file in
# the same preview uses (Postgres refuses a new enum value inside the transaction that added it).
# 0123 also alters public.auth_sessions (app_client), read on every signed-in request: no statement waits longer than
# this for a lock (the run fails instead and can be rerun).
LOCK_TIMEOUT='5s'

PREVIEW_MIGRATIONS=(
  "infra/aws/database/migrations/0123_message_reports_terms_acceptance.sql"
)
# Files that each hold one CREATE INDEX CONCURRENTLY (the concurrent-index step above). Never previewed.
CONCURRENT_INDEX_MIGRATIONS=(

)
is_concurrent_index() { local file; for file in "${CONCURRENT_INDEX_MIGRATIONS[@]}"; do [[ "$file" == "$1" ]] && return 0; done; return 1; }

[[ "${MESSAGE_REPORTS_TERMS_MIGRATION_EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || {
  echo "MESSAGE_REPORTS_TERMS_MIGRATION_EXPECTED_SHA must be an exact commit SHA." >&2
  exit 1
}
[[ "$(git rev-parse HEAD)" == "$MESSAGE_REPORTS_TERMS_MIGRATION_EXPECTED_SHA" ]] || { echo "Checkout is not the expected commit; refusing migration." >&2; exit 1; }
[[ "$(git remote get-url origin)" == "https://github.com/adityaps70/SEA-N-SHORE-CODEX.git" ]] || { echo "Checkout is not the Sea N Shore repository; refusing migration." >&2; exit 1; }
git diff --quiet HEAD -- "${MIGRATIONS[@]}" "$0" "$ACTION_FILE" || { echo "Migration files differ from the commit; refusing migration." >&2; exit 1; }
[[ "$(aws sts get-caller-identity --query Account --output text)" == "$EXPECTED_ACCOUNT" ]] || { echo "Unexpected AWS account; refusing migration." >&2; exit 1; }

ACTION="$(cut -d' ' -f1 < "$ACTION_FILE" | tr -d '[:space:]')"
# A manual "migrate-once" dispatch (already checked by the workflow: exact SHA + confirmation phrase)
# overrides the committed plan switch, so no execute/rearm commits are needed.
if [[ -n "${MESSAGE_REPORTS_TERMS_MIGRATION_ACTION:-}" ]]; then
  ACTION="$(tr -d '[:space:]' <<<"$MESSAGE_REPORTS_TERMS_MIGRATION_ACTION")"
fi
case "$ACTION" in
  plan|migrate-once) ;;
  *) echo "Unsupported message reports terms migration action: $ACTION" >&2; exit 1 ;;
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
        raise SystemExit(f'message reports terms migration {path} must hold exactly one "create index concurrently if not exists <name> on public.<table> (...)"')
    if re.search(r'\b(drop|truncate|delete|update|alter|grant|revoke|security\s+definer|unique)\b', codes[0], re.I):
        raise SystemExit(f'message reports terms migration {path} concurrent index contains forbidden SQL')
    print(f'MESSAGE_REPORTS_TERMS_MIGRATION_SQL_GUARD=CONCURRENT_INDEX file={path} statements=1')
    raise SystemExit(0)
# The only statements allowed to relax a rule or rewrite rows, word for word. Each needs the owner's approval and
# the same entry in the contract test's APPROVED list.
ALLOWED = {norm(s) for s in [
    # 0123 widens three check constraints: each is dropped if it exists and added again with a longer list, in one
    # statement (the old list's values all stay allowed, so no existing row can fail it).
    "alter table public.content_reports drop constraint if exists content_reports_target_type_check, add constraint content_reports_target_type_check check ( target_type in ('post', 'comment', 'job', 'event', 'profile', 'group', 'course_review', 'message') );",
    "alter table public.moderation_actions drop constraint if exists moderation_actions_target_type_check, add constraint moderation_actions_target_type_check check ( target_type in ('post', 'comment', 'job', 'event', 'profile', 'group', 'course_review', 'message') );",
    "alter table public.content_reports drop constraint if exists content_reports_reason_check, add constraint content_reports_reason_check check ( reason in ( 'spam', 'scam', 'misinformation', 'harassment', 'hate_or_abuse', 'unsafe_or_illegal', 'recruitment_fee', 'fake_company', 'misleading_salary', 'false_vacancy', 'suspicious_communication', 'inappropriate_content', 'impersonation', 'spam_or_scam', 'fake_profile', 'sexual_content', 'threats_or_violence', 'other' ) );",
]}
for index, statement in enumerate(parts):
    code = '\n'.join(line for line in statement.splitlines() if not line.lstrip().startswith('--')).strip()
    if not code:
        continue
    if norm(code) in ALLOWED:
        continue
    if re.search(r'\b(drop\s+(table|column|type|schema|index|function|trigger|constraint)|drop\s+not\s+null|truncate|delete\s+from|update\s+public\.|alter\s+column\s+\w+\s+type)\b', code, re.I):
        raise SystemExit(f'message reports terms migration {path} statement {index + 1} contains forbidden destructive SQL')
    if re.search(r'\bsecurity\s+definer\b', code, re.I):
        raise SystemExit(f'message reports terms migration {path} statement {index + 1} uses SECURITY DEFINER')
    if re.search(r'\bconcurrently\b', code, re.I):
        raise SystemExit(f'message reports terms migration {path} statement {index + 1} is not transaction-safe')
    if not code.rstrip().endswith(';'):
        raise SystemExit(f'message reports terms migration {path} statement {index + 1} is missing a semicolon')
print(f'MESSAGE_REPORTS_TERMS_MIGRATION_SQL_GUARD=ADDITIVE file={path} statements={len(parts)}')
PY
}

for migration in "${MIGRATIONS[@]}"; do
  [[ -f "$migration" ]] || { echo "Missing migration $migration" >&2; exit 1; }
  if is_concurrent_index "$migration"; then validate_sql "$migration" concurrent; else validate_sql "$migration" plain; fi
  echo "MESSAGE_REPORTS_TERMS_MIGRATION_SHA256 $(basename "$migration")=$(sha256sum "$migration" | cut -d' ' -f1)"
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

# Prerequisites (0123's header): 0055 (the 'group' target type), 0075 (the 'course_review' target type) and 0088
# (public.auth_sessions, for app_client) through the ledger; the older 0001, 0026, 0029, 0030 and 0066 through the
# catalog (tables, constraints, the app role).
LEDGER_EXISTS="$(read_count "SELECT count(*)::bigint FROM information_schema.tables WHERE table_schema='public' AND table_name='sea_n_shore_applied_migrations'")"
[[ "$LEDGER_EXISTS" == "1" ]] || { echo "The migration ledger is missing; refusing migration." >&2; exit 1; }
already_applied() { [[ "$(read_count "SELECT count(*)::bigint FROM public.sea_n_shore_applied_migrations WHERE name='$1'")" == "1" ]]; }
for prerequisite in 0055_community_groups_tagging 0075_learning_round_c 0088_site_fixes_round_h_release_2_seo; do
  already_applied "$prerequisite" || { echo "Migration $prerequisite is not applied yet; refusing migration." >&2; exit 1; }
done
PREREQUISITE_TABLES="$(read_count "SELECT count(*)::bigint FROM pg_class WHERE oid IN (to_regclass('public.profiles'), to_regclass('public.content_reports'), to_regclass('public.moderation_actions'), to_regclass('public.auth_sessions'))")"
[[ "$PREREQUISITE_TABLES" == "4" ]] || { echo "Expected public.profiles, content_reports, moderation_actions and auth_sessions (0001, 0026, 0088), found $PREREQUISITE_TABLES; refusing migration." >&2; exit 1; }
PREREQUISITE_CHECKS="$(read_count "SELECT count(*)::bigint FROM pg_constraint WHERE contype = 'c' AND ((conrelid = 'public.content_reports'::regclass AND conname IN ('content_reports_target_type_check', 'content_reports_reason_check')) OR (conrelid = 'public.moderation_actions'::regclass AND conname = 'moderation_actions_target_type_check'))")"
[[ "$PREREQUISITE_CHECKS" == "3" ]] || { echo "Expected the three report checks 0123 widens (0026, 0029, 0030, 0075), found $PREREQUISITE_CHECKS; refusing migration." >&2; exit 1; }
APP_ROLE="$(read_count "SELECT count(*)::bigint FROM pg_roles WHERE rolname = 'sea_n_shore_app'")"
[[ "$APP_ROLE" == "1" ]] || { echo "The app database role (0066) is missing; refusing migration." >&2; exit 1; }

PENDING=()
for migration in "${MIGRATIONS[@]}"; do
  name="$(basename "$migration" .sql)"
  if already_applied "$name"; then
    echo "MESSAGE_REPORTS_TERMS_MIGRATION_ALREADY_APPLIED $name"
  else
    echo "MESSAGE_REPORTS_TERMS_MIGRATION_PENDING $name"
    PENDING+=("$migration")
  fi
done

if [[ "${#PENDING[@]}" -eq 0 ]]; then
  echo "MESSAGE_REPORTS_TERMS_MIGRATION_ALREADY_APPLIED=true"
  exit 0
fi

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
    echo "MESSAGE_REPORTS_TERMS_MIGRATION_CONCURRENT_INDEX_PLAN index=$INDEX table=$TABLE state=$(index_state "$INDEX") rows_estimate=$ROWS (built outside a transaction on apply)"
  done
  if [[ "${#PREVIEW_B64[@]}" -ge 1 ]]; then
    PREVIEW_TX="$(begin_transaction)"
    [[ -n "$PREVIEW_TX" ]]
    trap 'rollback_transaction "$PREVIEW_TX"' EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM
    # 0123 alters public.auth_sessions, which every signed-in request reads: wait at most LOCK_TIMEOUT for each lock,
    # so a long transaction elsewhere makes this run fail (and be rerun) instead of queueing sign-ins behind it.
    data_api --transaction-id "$PREVIEW_TX" --sql "SET LOCAL lock_timeout = '$LOCK_TIMEOUT'" >/dev/null
    for encoded in "${PREVIEW_B64[@]}"; do
      data_api --transaction-id "$PREVIEW_TX" --sql "$(printf '%s' "$encoded" | base64 --decode)" >/dev/null
    done
    rollback_transaction "$PREVIEW_TX"
    trap - EXIT
  fi
  echo "MESSAGE_REPORTS_TERMS_MIGRATION_PREVIEW statements=${#PREVIEW_B64[@]} (rolled back)"
  echo "MESSAGE_REPORTS_TERMS_MIGRATION_PLAN_VERIFIED=true"
  echo "MESSAGE_REPORTS_TERMS_MIGRATION_PLAN_ONLY_NO_APPLY"
  exit 0
fi

[[ "$(bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1 | cut -f1)" == "$MESSAGE_REPORTS_TERMS_MIGRATION_EXPECTED_SHA" ]] || { echo "The feature branch has moved past the approved commit; refusing migration." >&2; exit 1; }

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

  data_api --transaction-id "$tx_id" --sql "SELECT pg_advisory_xact_lock(hashtext('sea-n-shore-message-reports-terms-$name')::bigint)" >/dev/null
  # As in the preview: never queue signed-in requests behind this transaction for longer than LOCK_TIMEOUT.
  data_api --transaction-id "$tx_id" --sql "SET LOCAL lock_timeout = '$LOCK_TIMEOUT'" >/dev/null
  for encoded in "${STATEMENT_B64[@]}"; do
    SQL="$(printf '%s' "$encoded" | base64 --decode)"
    data_api --transaction-id "$tx_id" --sql "$SQL" >/dev/null
  done
  data_api --transaction-id "$tx_id" --sql "INSERT INTO public.sea_n_shore_applied_migrations (name, sha256, git_sha) VALUES ('$name', '$digest', '$MESSAGE_REPORTS_TERMS_MIGRATION_EXPECTED_SHA') ON CONFLICT (name) DO NOTHING" >/dev/null

  aws rds-data commit-transaction --region "$AWS_REGION" --resource-arn "$CLUSTER_ARN" --secret-arn "$SECRET_ARN" --transaction-id "$tx_id" >/dev/null
  committed=true
  trap - RETURN
  echo "MESSAGE_REPORTS_TERMS_MIGRATION_APPLIED $name"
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
    echo "MESSAGE_REPORTS_TERMS_MIGRATION_CONCURRENT_INDEX_INVALID_DROPPED index=$index (left by an earlier interrupted build)"
  fi
  if ! output="$(data_api --continue-after-timeout --sql "$sql" 2>&1 >/dev/null)"; then
    echo "MESSAGE_REPORTS_TERMS_MIGRATION_CONCURRENT_INDEX_CALL $(grep -oE 'An error occurred \([A-Za-z]+\)' <<<"$output" | head -1 || echo 'failed') (checking the catalog)"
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
      echo "MESSAGE_REPORTS_TERMS_MIGRATION_CONCURRENT_INDEX_INVALID_DROPPED index=$index" >&2
      echo "The $index build left an INVALID index; it was dropped. Refusing migration." >&2
      exit 1 ;;
    *) echo "The $index index was not created; refusing migration." >&2; exit 1 ;;
  esac
  data_api --sql "INSERT INTO public.sea_n_shore_applied_migrations (name, sha256, git_sha) VALUES ('$name', '$digest', '$MESSAGE_REPORTS_TERMS_MIGRATION_EXPECTED_SHA') ON CONFLICT (name) DO NOTHING" >/dev/null
  echo "MESSAGE_REPORTS_TERMS_MIGRATION_CONCURRENT_INDEX_VALID index=$index table=$table"
  echo "MESSAGE_REPORTS_TERMS_MIGRATION_APPLIED $name"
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

# Checks after apply (catalog only, never member rows): both target-type checks allow 'message', the reason check
# allows the two new reasons, terms_acceptances exists with its key, checks and foreign key, readable and writable
# by the app role, auth_sessions has app_client (boolean, not null, default false), and apple_sign_ins exists with its
# key, three checks and Cognito-user index, readable, writable and removable by the app role.
TARGET_CHECKS="$(read_count "SELECT count(*)::bigint FROM pg_constraint WHERE contype = 'c' AND convalidated AND conname IN ('content_reports_target_type_check', 'moderation_actions_target_type_check') AND conrelid IN ('public.content_reports'::regclass, 'public.moderation_actions'::regclass) AND pg_get_constraintdef(oid) LIKE '%''message''%' AND pg_get_constraintdef(oid) LIKE '%''course_review''%'")"
[[ "$TARGET_CHECKS" == "2" ]] || { echo "Expected both target-type checks to allow 'message' after apply, found $TARGET_CHECKS." >&2; exit 1; }
REASON_CHECK="$(read_count "SELECT count(*)::bigint FROM pg_constraint WHERE contype = 'c' AND convalidated AND conrelid = 'public.content_reports'::regclass AND conname = 'content_reports_reason_check' AND pg_get_constraintdef(oid) LIKE '%''sexual_content''%' AND pg_get_constraintdef(oid) LIKE '%''threats_or_violence''%' AND pg_get_constraintdef(oid) LIKE '%''fake_profile''%'")"
[[ "$REASON_CHECK" == "1" ]] || { echo "Expected the reason check to allow the two new reasons after apply, found $REASON_CHECK." >&2; exit 1; }
TERMS_COLUMNS="$(read_count "SELECT count(*)::bigint FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'terms_acceptances' AND is_nullable = 'NO' AND ((column_name = 'profile_id' AND data_type = 'uuid') OR (column_name = 'terms_version' AND data_type = 'text') OR (column_name = 'accepted_at' AND data_type = 'timestamp with time zone' AND column_default LIKE '%now()%') OR (column_name = 'source' AND data_type = 'text'))")"
[[ "$TERMS_COLUMNS" == "4" ]] || { echo "Expected the four terms_acceptances columns after apply, found $TERMS_COLUMNS." >&2; exit 1; }
TERMS_CONSTRAINTS="$(read_count "SELECT count(*)::bigint FROM pg_constraint WHERE conrelid = 'public.terms_acceptances'::regclass AND convalidated AND ((contype = 'p') OR (contype = 'c' AND conname IN ('terms_acceptances_version_check', 'terms_acceptances_source_check')) OR (contype = 'f' AND confrelid = 'public.profiles'::regclass AND confdeltype = 'c'))")"
[[ "$TERMS_CONSTRAINTS" == "4" ]] || { echo "Expected the terms_acceptances key, two checks and cascading profile key after apply, found $TERMS_CONSTRAINTS." >&2; exit 1; }
TERMS_APP_ACCESS="$(read_count "SELECT count(*)::bigint FROM pg_roles r WHERE r.rolname = 'sea_n_shore_app' AND has_table_privilege(r.oid, 'public.terms_acceptances', 'SELECT') AND has_table_privilege(r.oid, 'public.terms_acceptances', 'INSERT')")"
[[ "$TERMS_APP_ACCESS" == "1" ]] || { echo "Expected the app role to read and write terms_acceptances (0066 default privileges) after apply, found $TERMS_APP_ACCESS." >&2; exit 1; }
APP_CLIENT_COLUMN="$(read_count "SELECT count(*)::bigint FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'auth_sessions' AND column_name = 'app_client' AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'false'")"
[[ "$APP_CLIENT_COLUMN" == "1" ]] || { echo "Expected the auth_sessions.app_client column (boolean, not null, default false) after apply, found $APP_CLIENT_COLUMN." >&2; exit 1; }
APPLE_COLUMNS="$(read_count "SELECT count(*)::bigint FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'apple_sign_ins' AND is_nullable = 'NO' AND ((column_name IN ('apple_subject', 'cognito_username', 'refresh_token_ciphertext') AND data_type = 'text') OR (column_name IN ('created_at', 'updated_at') AND data_type = 'timestamp with time zone' AND column_default LIKE '%now()%'))")"
[[ "$APPLE_COLUMNS" == "5" ]] || { echo "Expected the five apple_sign_ins columns after apply, found $APPLE_COLUMNS." >&2; exit 1; }
APPLE_CONSTRAINTS="$(read_count "SELECT count(*)::bigint FROM pg_constraint WHERE conrelid = 'public.apple_sign_ins'::regclass AND convalidated AND ((contype = 'p') OR (contype = 'c' AND conname IN ('apple_sign_ins_subject_check', 'apple_sign_ins_username_check', 'apple_sign_ins_token_check')))")"
[[ "$APPLE_CONSTRAINTS" == "4" ]] || { echo "Expected the apple_sign_ins key and three checks after apply, found $APPLE_CONSTRAINTS." >&2; exit 1; }
APPLE_INDEX="$(read_count "SELECT count(*)::bigint FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'apple_sign_ins' AND indexname = 'apple_sign_ins_cognito_username_idx'")"
[[ "$APPLE_INDEX" == "1" ]] || { echo "Expected the apple_sign_ins Cognito user index after apply, found $APPLE_INDEX." >&2; exit 1; }
APPLE_APP_ACCESS="$(read_count "SELECT count(*)::bigint FROM pg_roles r WHERE r.rolname = 'sea_n_shore_app' AND has_table_privilege(r.oid, 'public.apple_sign_ins', 'SELECT') AND has_table_privilege(r.oid, 'public.apple_sign_ins', 'INSERT') AND has_table_privilege(r.oid, 'public.apple_sign_ins', 'UPDATE') AND has_table_privilege(r.oid, 'public.apple_sign_ins', 'DELETE')")"
[[ "$APPLE_APP_ACCESS" == "1" ]] || { echo "Expected the app role to read, write and remove apple_sign_ins rows (0066 default privileges) after apply, found $APPLE_APP_ACCESS." >&2; exit 1; }
echo "MESSAGE_REPORTS_TERMS_MIGRATION_SCHEMA target_checks=$TARGET_CHECKS reason_check=$REASON_CHECK terms_columns=$TERMS_COLUMNS terms_constraints=$TERMS_CONSTRAINTS app_access=$TERMS_APP_ACCESS app_client_column=$APP_CLIENT_COLUMN apple_columns=$APPLE_COLUMNS apple_constraints=$APPLE_CONSTRAINTS apple_index=$APPLE_INDEX apple_app_access=$APPLE_APP_ACCESS"

echo "MESSAGE_REPORTS_TERMS_MIGRATION_APPLY_VERIFIED=true"
