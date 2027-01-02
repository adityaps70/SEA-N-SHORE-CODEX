#!/usr/bin/env bash
# Applies the Founding Member migration (0118_lifetime_plan) to the staging Aurora cluster through the RDS Data API, in
# its own arm (owner: Founding Member is released with its own database update and deploy, after the first January
# deploy is live and stable). One file:
#   0118 Founding Member, Lifetime (#898): public.lifetime_plan_orders with its checks and indexes, the
#        tax_invoices.lifetime_order_id column with the one-order check, the account_subscriptions lifetime check, and
#        public.founding_member_badge_settings.
# Copied from the January migration runner (january-migration.sh); the file list, the pinned digest, the one approved
# statement, the prerequisites, the sizing lines and the checks after apply differ, and the concurrent-index step is left
# out (0118 builds no index concurrently).
# 0118 needs exactly one approved exception, as its header says, listed word for word in APPROVED below and in the
# contract test: "alter table public.tax_invoices alter column order_id drop not null;" (an invoice now belongs to one
# course order or one lifetime order; a check added in the same file makes sure every invoice still names exactly one).
# Every other statement is additive. No row is rewritten or deleted.
# The file must match the digest reviewed with it (MIGRATION_SHA256 below, also pinned in the contract test): a changed
# 0118 is refused until the pin is reviewed and changed with it.
# The file is split on "-- statement-breakpoint", checked against the additive-only rules (plus the approved statement),
# and applied in one transaction under an advisory lock. It is idempotent; a ledger row records it.
#
# A plan run previews the file in a transaction that is always rolled back.
# Evidence lines (the workflow reads only the last line of each path):
#   nothing pending  -> FOUNDING_MEMBER_MIGRATION_ALREADY_APPLIED=true
#   plan             -> FOUNDING_MEMBER_MIGRATION_PLAN_VERIFIED=true, then FOUNDING_MEMBER_MIGRATION_PLAN_ONLY_NO_APPLY
#   migrate-once     -> FOUNDING_MEMBER_MIGRATION_APPLY_VERIFIED=true
set -euo pipefail
umask 077
export AWS_PAGER=""

EXPECTED_ACCOUNT="310356785722"
AWS_REGION="${AWS_REGION:-ap-south-1}"
CLUSTER_ID="sea-n-shore-staging-aurora"
DATABASE_NAME="sea_n_shore"
ACTION_FILE="scripts/aws/founding-member-migration-action.txt"
MIGRATIONS=(
  "infra/aws/database/migrations/0118_lifetime_plan.sql"
)
# The reviewed digest of 0118 (the file in #898). Any other content is refused.
MIGRATION_SHA256="da4a787af075157f3a8f022a346ac2ff30d40436f03cefeb9cadd39ef7145bc0"
# 0118 adds a check to public.account_subscriptions (read on every page that checks a plan) and alters
# public.tax_invoices. No statement waits longer than this for a lock (the run fails instead and can be rerun), so the
# transaction stays short and members never queue behind it for long.
LOCK_TIMEOUT='2s'

[[ "${FOUNDING_MEMBER_MIGRATION_EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || {
  echo "FOUNDING_MEMBER_MIGRATION_EXPECTED_SHA must be an exact commit SHA." >&2
  exit 1
}
[[ "$(git rev-parse HEAD)" == "$FOUNDING_MEMBER_MIGRATION_EXPECTED_SHA" ]] || { echo "Checkout is not the expected commit; refusing migration." >&2; exit 1; }
[[ "$(git remote get-url origin)" == "https://github.com/adityaps70/SEA-N-SHORE-CODEX.git" ]] || { echo "Checkout is not the Sea N Shore repository; refusing migration." >&2; exit 1; }
git diff --quiet HEAD -- "${MIGRATIONS[@]}" "$0" "$ACTION_FILE" || { echo "Migration files differ from the commit; refusing migration." >&2; exit 1; }
[[ "$(aws sts get-caller-identity --query Account --output text)" == "$EXPECTED_ACCOUNT" ]] || { echo "Unexpected AWS account; refusing migration." >&2; exit 1; }

ACTION="$(cut -d' ' -f1 < "$ACTION_FILE" | tr -d '[:space:]')"
# A manual "migrate-once" dispatch (already checked by the workflow: exact SHA + confirmation phrase)
# overrides the committed plan switch, so no execute/rearm commits are needed.
if [[ -n "${FOUNDING_MEMBER_MIGRATION_ACTION:-}" ]]; then
  ACTION="$(tr -d '[:space:]' <<<"$FOUNDING_MEMBER_MIGRATION_ACTION")"
fi
case "$ACTION" in
  plan|migrate-once) ;;
  *) echo "Unsupported Founding Member migration action: $ACTION" >&2; exit 1 ;;
esac

validate_sql() {
  python3 - "$1" <<'PY'
import re, sys
path = sys.argv[1]
sql = open(path, encoding='utf-8').read().strip()
parts = [p.strip() for p in re.split(r'^\s*-- statement-breakpoint\s*$', sql, flags=re.M) if p.strip()]
if not parts:
    raise SystemExit(f'no statements in {path}')
def norm(text):
    return ' '.join(text.split())
# The only statements allowed to relax a rule or rewrite rows, word for word. Each needs the owner's approval and
# the same entry in the contract test's APPROVED list. Each must appear exactly once.
ALLOWED = {norm(s) for s in [
    # Founding Member (0118 header): an invoice belongs to one course order or one lifetime order; the one-order check
    # added in the same file keeps every invoice naming exactly one.
    "alter table public.tax_invoices alter column order_id drop not null;",
]}
seen = {}
for index, statement in enumerate(parts):
    code = '\n'.join(line for line in statement.splitlines() if not line.lstrip().startswith('--')).strip()
    if not code:
        continue
    if norm(code) in ALLOWED:
        seen[norm(code)] = seen.get(norm(code), 0) + 1
        continue
    if re.search(r'\b(drop\s+(table|column|type|schema|index|function|trigger|constraint)|drop\s+not\s+null|drop\s+default|truncate|delete\s+from|update\s+public\.|alter\s+column\s+\w+\s+type)\b', code, re.I):
        raise SystemExit(f'Founding Member migration {path} statement {index + 1} contains forbidden destructive SQL')
    if re.search(r'\b(grant|revoke)\b', code, re.I):
        raise SystemExit(f'Founding Member migration {path} statement {index + 1} changes privileges')
    if re.search(r'\bsecurity\s+definer\b', code, re.I):
        raise SystemExit(f'Founding Member migration {path} statement {index + 1} uses SECURITY DEFINER')
    if re.search(r'\bconcurrently\b', code, re.I):
        raise SystemExit(f'Founding Member migration {path} statement {index + 1} is not transaction-safe')
    if not code.rstrip().endswith(';'):
        raise SystemExit(f'Founding Member migration {path} statement {index + 1} is missing a semicolon')
for statement in ALLOWED:
    if seen.get(statement, 0) != 1:
        raise SystemExit(f'Founding Member migration {path} must hold the approved statement exactly once: {statement}')
print(f'FOUNDING_MEMBER_MIGRATION_SQL_GUARD=ADDITIVE_PLUS_APPROVED file={path} statements={len(parts)} approved={len(ALLOWED)}')
PY
}

for migration in "${MIGRATIONS[@]}"; do
  [[ -f "$migration" ]] || { echo "Missing migration $migration" >&2; exit 1; }
  validate_sql "$migration"
  DIGEST="$(sha256sum "$migration" | cut -d' ' -f1)"
  echo "FOUNDING_MEMBER_MIGRATION_SHA256 $(basename "$migration")=$DIGEST"
  [[ "$DIGEST" == "$MIGRATION_SHA256" ]] || { echo "$(basename "$migration") does not match the reviewed digest; refusing migration." >&2; exit 1; }
  echo "FOUNDING_MEMBER_MIGRATION_SHA256_MATCHES_REVIEWED=true"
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

# Prerequisites: 0076 (tax invoices) in the ledger, then the objects 0118 builds on, in the catalog: profiles (0047),
# account_subscriptions (0032), tax_invoices with its order_id column (0076), and the app role (0066) whose default
# privileges cover the new tables.
LEDGER_EXISTS="$(read_count "SELECT count(*)::bigint FROM information_schema.tables WHERE table_schema='public' AND table_name='sea_n_shore_applied_migrations'")"
[[ "$LEDGER_EXISTS" == "1" ]] || { echo "The migration ledger is missing; refusing migration." >&2; exit 1; }
already_applied() { [[ "$(read_count "SELECT count(*)::bigint FROM public.sea_n_shore_applied_migrations WHERE name='$1'")" == "1" ]]; }
for prerequisite in 0076_gst_invoices_payout_tax; do
  already_applied "$prerequisite" || { echo "Migration $prerequisite is not applied yet; refusing migration." >&2; exit 1; }
done
PREREQUISITE_TABLES="$(read_count "SELECT count(*)::bigint FROM pg_class WHERE oid IN (to_regclass('public.profiles'), to_regclass('public.account_subscriptions'), to_regclass('public.tax_invoices'))")"
[[ "$PREREQUISITE_TABLES" == "3" ]] || { echo "Expected profiles, account_subscriptions and tax_invoices, found $PREREQUISITE_TABLES; refusing migration." >&2; exit 1; }
PREREQUISITE_ORDER_COLUMN="$(read_count "SELECT count(*)::bigint FROM pg_attribute WHERE attrelid = to_regclass('public.tax_invoices') AND attname = 'order_id' AND NOT attisdropped")"
[[ "$PREREQUISITE_ORDER_COLUMN" == "1" ]] || { echo "Expected tax_invoices.order_id (0076), found $PREREQUISITE_ORDER_COLUMN; refusing migration." >&2; exit 1; }
APP_ROLE="$(read_count "SELECT count(*)::bigint FROM pg_roles WHERE rolname = 'sea_n_shore_app'")"
[[ "$APP_ROLE" == "1" ]] || { echo "The app database role (0066) is missing; refusing migration." >&2; exit 1; }

PENDING=()
for migration in "${MIGRATIONS[@]}"; do
  name="$(basename "$migration" .sql)"
  if already_applied "$name"; then
    echo "FOUNDING_MEMBER_MIGRATION_ALREADY_APPLIED $name"
  else
    echo "FOUNDING_MEMBER_MIGRATION_PENDING $name"
    PENDING+=("$migration")
  fi
done

if [[ "${#PENDING[@]}" -eq 0 ]]; then
  echo "FOUNDING_MEMBER_MIGRATION_ALREADY_APPLIED=true"
  exit 0
fi

# Sizing (counts only, no member data): the invoices the one-order check is validated against (every one must have an
# order_id: invoices_without_order must be 0), and the subscription rows the lifetime check is validated against (none
# may be billed by 'lifetime' yet: lifetime_rows must be 0).
SIZING_INVOICES="$(read_count "SELECT count(*)::bigint FROM public.tax_invoices")"
SIZING_INVOICES_WITHOUT_ORDER="$(read_count "SELECT count(*)::bigint FROM public.tax_invoices WHERE order_id IS NULL")"
SIZING_SUBSCRIPTIONS="$(read_count "SELECT count(*)::bigint FROM public.account_subscriptions")"
SIZING_LIFETIME_ROWS="$(read_count "SELECT count(*)::bigint FROM public.account_subscriptions WHERE billing_provider = 'lifetime'")"
echo "FOUNDING_MEMBER_MIGRATION_SIZING invoices=$SIZING_INVOICES invoices_without_order=$SIZING_INVOICES_WITHOUT_ORDER subscriptions=$SIZING_SUBSCRIPTIONS lifetime_rows=$SIZING_LIFETIME_ROWS"
[[ "$SIZING_INVOICES_WITHOUT_ORDER" == "0" ]] || { echo "Found invoices without an order; the one-order check would fail. Refusing migration." >&2; exit 1; }
[[ "$SIZING_LIFETIME_ROWS" == "0" ]] || { echo "Found subscription rows billed by 'lifetime' before 0118; refusing migration." >&2; exit 1; }

if [[ "$ACTION" == "plan" ]]; then
  # Preview the pending file against the real schema in a transaction that is always rolled back.
  PREVIEW_B64=()
  for migration in "${PENDING[@]}"; do
    mapfile -t FILE_B64 < <(statements_b64 "$migration")
    PREVIEW_B64+=("${FILE_B64[@]}")
  done
  if [[ "${#PREVIEW_B64[@]}" -ge 1 ]]; then
    PREVIEW_TX="$(begin_transaction)"
    [[ -n "$PREVIEW_TX" ]]
    trap 'rollback_transaction "$PREVIEW_TX"' EXIT; trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM
    # Wait at most LOCK_TIMEOUT for each lock, so a long transaction elsewhere makes this run fail (and be rerun)
    # instead of queueing members behind it.
    data_api --transaction-id "$PREVIEW_TX" --sql "SET LOCAL lock_timeout = '$LOCK_TIMEOUT'" >/dev/null
    for encoded in "${PREVIEW_B64[@]}"; do
      data_api --transaction-id "$PREVIEW_TX" --sql "$(printf '%s' "$encoded" | base64 --decode)" >/dev/null
    done
    rollback_transaction "$PREVIEW_TX"
    trap - EXIT
  fi
  echo "FOUNDING_MEMBER_MIGRATION_PREVIEW statements=${#PREVIEW_B64[@]} (rolled back)"
  echo "FOUNDING_MEMBER_MIGRATION_PLAN_VERIFIED=true"
  echo "FOUNDING_MEMBER_MIGRATION_PLAN_ONLY_NO_APPLY"
  exit 0
fi

[[ "$(bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1 | cut -f1)" == "$FOUNDING_MEMBER_MIGRATION_EXPECTED_SHA" ]] || { echo "The feature branch has moved past the approved commit; refusing migration." >&2; exit 1; }

apply_migration_file() {
  local migration="$1"
  local name digest tx_id committed
  name="$(basename "$migration" .sql)"
  digest="$(sha256sum "$migration" | cut -d' ' -f1)"
  [[ "$digest" == "$MIGRATION_SHA256" ]] || { echo "$name does not match the reviewed digest; refusing migration." >&2; exit 1; }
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

  data_api --transaction-id "$tx_id" --sql "SELECT pg_advisory_xact_lock(hashtext('sea-n-shore-founding-member-$name')::bigint)" >/dev/null
  # As in the preview: never queue members behind this transaction for longer than LOCK_TIMEOUT.
  data_api --transaction-id "$tx_id" --sql "SET LOCAL lock_timeout = '$LOCK_TIMEOUT'" >/dev/null
  for encoded in "${STATEMENT_B64[@]}"; do
    SQL="$(printf '%s' "$encoded" | base64 --decode)"
    data_api --transaction-id "$tx_id" --sql "$SQL" >/dev/null
  done
  data_api --transaction-id "$tx_id" --sql "INSERT INTO public.sea_n_shore_applied_migrations (name, sha256, git_sha) VALUES ('$name', '$digest', '$FOUNDING_MEMBER_MIGRATION_EXPECTED_SHA') ON CONFLICT (name) DO NOTHING" >/dev/null

  aws rds-data commit-transaction --region "$AWS_REGION" --resource-arn "$CLUSTER_ARN" --secret-arn "$SECRET_ARN" --transaction-id "$tx_id" >/dev/null
  committed=true
  trap - RETURN
  echo "FOUNDING_MEMBER_MIGRATION_APPLIED $name"
}

for migration in "${PENDING[@]}"; do
  apply_migration_file "$migration"
done

for migration in "${MIGRATIONS[@]}"; do
  name="$(basename "$migration" .sql)"
  already_applied "$name" || { echo "Ledger is missing $name after apply." >&2; exit 1; }
done

# Checks after apply (catalog only, never member rows).
# 1. public.lifetime_plan_orders: the table, its primary key and six named indexes (four of them unique), its 24 checks
#    (all validated), and the app role's access to it.
LIFETIME_TABLE="$(read_count "SELECT count(*)::bigint FROM pg_class WHERE oid = to_regclass('public.lifetime_plan_orders') AND relkind = 'r'")"
[[ "$LIFETIME_TABLE" == "1" ]] || { echo "Expected public.lifetime_plan_orders after apply, found $LIFETIME_TABLE." >&2; exit 1; }
LIFETIME_INDEXES="$(read_count "SELECT count(*)::bigint FROM pg_index WHERE indrelid = to_regclass('public.lifetime_plan_orders') AND indisvalid AND indisready AND indexrelid IN (to_regclass('public.lifetime_plan_orders_pkey'), to_regclass('public.lifetime_plan_orders_provider_order_key'), to_regclass('public.lifetime_plan_orders_provider_payment_key'), to_regclass('public.lifetime_plan_orders_open_order_key'), to_regclass('public.lifetime_plan_orders_honoured_paid_key'), to_regclass('public.lifetime_plan_orders_seats_idx'), to_regclass('public.lifetime_plan_orders_profile_idx'))")"
[[ "$LIFETIME_INDEXES" == "7" ]] || { echo "Expected the primary key and the six lifetime order indexes after apply, found $LIFETIME_INDEXES." >&2; exit 1; }
LIFETIME_UNIQUE="$(read_count "SELECT count(*)::bigint FROM pg_index WHERE indisunique AND indexrelid IN (to_regclass('public.lifetime_plan_orders_provider_order_key'), to_regclass('public.lifetime_plan_orders_provider_payment_key'), to_regclass('public.lifetime_plan_orders_open_order_key'), to_regclass('public.lifetime_plan_orders_honoured_paid_key'))")"
[[ "$LIFETIME_UNIQUE" == "4" ]] || { echo "Expected the four unique lifetime order indexes (order id, payment id, one open order, one honoured paid order) after apply, found $LIFETIME_UNIQUE." >&2; exit 1; }
LIFETIME_PARTIAL="$(read_count "SELECT count(*)::bigint FROM pg_index WHERE indexrelid IN (to_regclass('public.lifetime_plan_orders_open_order_key'), to_regclass('public.lifetime_plan_orders_honoured_paid_key'), to_regclass('public.lifetime_plan_orders_provider_payment_key')) AND indpred IS NOT NULL")"
[[ "$LIFETIME_PARTIAL" == "3" ]] || { echo "Expected the three partial lifetime order indexes after apply, found $LIFETIME_PARTIAL." >&2; exit 1; }
LIFETIME_CHECKS="$(read_count "SELECT count(*)::bigint FROM pg_constraint WHERE conrelid = to_regclass('public.lifetime_plan_orders') AND contype = 'c' AND convalidated AND conname LIKE 'lifetime_plan_orders_%_check'")"
[[ "$LIFETIME_CHECKS" == "24" ]] || { echo "Expected the 24 lifetime order checks after apply, found $LIFETIME_CHECKS." >&2; exit 1; }
LIFETIME_APP_ACCESS="$(read_count "SELECT count(*)::bigint FROM pg_roles r WHERE r.rolname = 'sea_n_shore_app' AND has_table_privilege(r.oid, 'public.lifetime_plan_orders', 'SELECT') AND has_table_privilege(r.oid, 'public.lifetime_plan_orders', 'INSERT') AND has_table_privilege(r.oid, 'public.lifetime_plan_orders', 'UPDATE')")"
[[ "$LIFETIME_APP_ACCESS" == "1" ]] || { echo "Expected the app role to read and write lifetime_plan_orders after apply, found $LIFETIME_APP_ACCESS." >&2; exit 1; }
echo "FOUNDING_MEMBER_MIGRATION_SCHEMA lifetime_table=$LIFETIME_TABLE lifetime_indexes=$LIFETIME_INDEXES lifetime_unique=$LIFETIME_UNIQUE lifetime_partial=$LIFETIME_PARTIAL lifetime_checks=$LIFETIME_CHECKS lifetime_app_access=$LIFETIME_APP_ACCESS"

# 2. public.tax_invoices: the nullable lifetime_order_id column, unique, referencing lifetime_plan_orders (on delete
#    restrict); order_id now nullable; the validated one-order check (exactly one of order_id and lifetime_order_id).
TAX_LIFETIME_COLUMN="$(read_count "SELECT count(*)::bigint FROM pg_attribute WHERE attrelid = to_regclass('public.tax_invoices') AND attname = 'lifetime_order_id' AND NOT attisdropped AND NOT attnotnull AND atttypid = 'uuid'::regtype")"
[[ "$TAX_LIFETIME_COLUMN" == "1" ]] || { echo "Expected the nullable uuid tax_invoices.lifetime_order_id after apply, found $TAX_LIFETIME_COLUMN." >&2; exit 1; }
TAX_LIFETIME_UNIQUE="$(read_count "SELECT count(*)::bigint FROM pg_constraint WHERE conrelid = to_regclass('public.tax_invoices') AND contype = 'u' AND pg_get_constraintdef(oid) = 'UNIQUE (lifetime_order_id)'")"
[[ "$TAX_LIFETIME_UNIQUE" == "1" ]] || { echo "Expected tax_invoices.lifetime_order_id to be unique after apply, found $TAX_LIFETIME_UNIQUE." >&2; exit 1; }
TAX_LIFETIME_REFERENCE="$(read_count "SELECT count(*)::bigint FROM pg_constraint WHERE conrelid = to_regclass('public.tax_invoices') AND contype = 'f' AND confrelid = to_regclass('public.lifetime_plan_orders') AND confdeltype = 'r'")"
[[ "$TAX_LIFETIME_REFERENCE" == "1" ]] || { echo "Expected tax_invoices.lifetime_order_id to reference lifetime_plan_orders (on delete restrict) after apply, found $TAX_LIFETIME_REFERENCE." >&2; exit 1; }
TAX_ORDER_NULLABLE="$(read_count "SELECT count(*)::bigint FROM pg_attribute WHERE attrelid = to_regclass('public.tax_invoices') AND attname = 'order_id' AND NOT attisdropped AND NOT attnotnull")"
[[ "$TAX_ORDER_NULLABLE" == "1" ]] || { echo "Expected tax_invoices.order_id to be nullable after apply, found $TAX_ORDER_NULLABLE." >&2; exit 1; }
TAX_ONE_ORDER_CHECK="$(read_count "SELECT count(*)::bigint FROM pg_constraint WHERE conrelid = to_regclass('public.tax_invoices') AND conname = 'tax_invoices_one_order_check' AND contype = 'c' AND convalidated AND pg_get_constraintdef(oid) = 'CHECK (((order_id IS NULL) <> (lifetime_order_id IS NULL)))'")"
[[ "$TAX_ONE_ORDER_CHECK" == "1" ]] || { echo "Expected the validated tax_invoices_one_order_check after apply, found $TAX_ONE_ORDER_CHECK." >&2; exit 1; }
echo "FOUNDING_MEMBER_MIGRATION_SCHEMA tax_lifetime_column=$TAX_LIFETIME_COLUMN tax_lifetime_unique=$TAX_LIFETIME_UNIQUE tax_lifetime_reference=$TAX_LIFETIME_REFERENCE tax_order_nullable=$TAX_ORDER_NULLABLE tax_one_order_check=$TAX_ONE_ORDER_CHECK"

# 3. public.account_subscriptions: the validated lifetime check (a lifetime row is a member's Creator Pro, named by a
#    'pln_' order id, with no end date while current).
SUBSCRIPTION_LIFETIME_CHECK="$(read_count "SELECT count(*)::bigint FROM pg_constraint WHERE conrelid = to_regclass('public.account_subscriptions') AND conname = 'account_subscriptions_lifetime_check' AND contype = 'c' AND convalidated AND pg_get_constraintdef(oid) LIKE '%billing_provider IS DISTINCT FROM ''lifetime''%' AND pg_get_constraintdef(oid) LIKE '%creator_pro%' AND pg_get_constraintdef(oid) LIKE '%current_period_ends_at IS NULL%'")"
[[ "$SUBSCRIPTION_LIFETIME_CHECK" == "1" ]] || { echo "Expected the validated account_subscriptions_lifetime_check after apply, found $SUBSCRIPTION_LIFETIME_CHECK." >&2; exit 1; }

# 4. public.founding_member_badge_settings: the table keyed by the member (deleted with the profile), its three
#    columns, and the app role's access to it.
BADGE_TABLE="$(read_count "SELECT count(*)::bigint FROM pg_class WHERE oid = to_regclass('public.founding_member_badge_settings') AND relkind = 'r'")"
[[ "$BADGE_TABLE" == "1" ]] || { echo "Expected public.founding_member_badge_settings after apply, found $BADGE_TABLE." >&2; exit 1; }
BADGE_COLUMNS="$(read_count "SELECT count(*)::bigint FROM pg_attribute WHERE attrelid = to_regclass('public.founding_member_badge_settings') AND attnum > 0 AND NOT attisdropped AND attname IN ('profile_id', 'hidden', 'updated_at')")"
[[ "$BADGE_COLUMNS" == "3" ]] || { echo "Expected the three badge settings columns after apply, found $BADGE_COLUMNS." >&2; exit 1; }
BADGE_KEY="$(read_count "SELECT count(*)::bigint FROM pg_constraint WHERE conrelid = to_regclass('public.founding_member_badge_settings') AND ((contype = 'p' AND pg_get_constraintdef(oid) = 'PRIMARY KEY (profile_id)') OR (contype = 'f' AND confrelid = to_regclass('public.profiles') AND confdeltype = 'c'))")"
[[ "$BADGE_KEY" == "2" ]] || { echo "Expected the badge settings primary key and its profile reference (on delete cascade) after apply, found $BADGE_KEY." >&2; exit 1; }
BADGE_APP_ACCESS="$(read_count "SELECT count(*)::bigint FROM pg_roles r WHERE r.rolname = 'sea_n_shore_app' AND has_table_privilege(r.oid, 'public.founding_member_badge_settings', 'SELECT') AND has_table_privilege(r.oid, 'public.founding_member_badge_settings', 'INSERT') AND has_table_privilege(r.oid, 'public.founding_member_badge_settings', 'UPDATE')")"
[[ "$BADGE_APP_ACCESS" == "1" ]] || { echo "Expected the app role to read and write founding_member_badge_settings after apply, found $BADGE_APP_ACCESS." >&2; exit 1; }
echo "FOUNDING_MEMBER_MIGRATION_SCHEMA subscription_lifetime_check=$SUBSCRIPTION_LIFETIME_CHECK badge_table=$BADGE_TABLE badge_columns=$BADGE_COLUMNS badge_key=$BADGE_KEY badge_app_access=$BADGE_APP_ACCESS"

echo "FOUNDING_MEMBER_MIGRATION_APPLY_VERIFIED=true"
