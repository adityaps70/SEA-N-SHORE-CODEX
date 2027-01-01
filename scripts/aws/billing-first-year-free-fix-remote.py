#!/usr/bin/env python3
"""Owner decision (31 Dec), for one Organization Pro yearly plain purchase approved on 1 Dec 2026: "first year free,
access through 1 December 2027. No payment link or invoice. Do not cancel the mandate."

Runs on the bootstrap host through SSM (scripts/aws/billing-first-year-free-fix.sh).

  --plan     prints what fix-once would change. Reads nothing: no database, no Cashfree, no secret.
  fix-once   in ONE database transaction, under the billing ledger's own subject lock:
               * selects the checkout with the report's case selector (billing-unpaid-mandates-report-remote.py
                 CASE_WHERE) and refuses unless EXACTLY one matches and its state is exactly as expected: approved and
                 active, not cancelled, no successful charge (ours and Cashfree's), its own access row for the
                 organization, nothing paid through yet, and at Cashfree (GET only) status ACTIVE with
                 next_schedule_date on 1 Dec 2027 (India time);
               * sets the checkout's paid_through_at to 1 Dec 2027 00:00 IST and next_charge_at to Cashfree's
                 next_schedule_date;
               * sets the mandate's access row to active until paid through + RENEWAL_GRACE_DAYS (3), the app's normal
                 auto-renew access end (plans.ts autoRenewAccessUntil), so the 1 Dec 2027 renewal charge can land;
               * writes two payment_audit_events rows (actor admin, reason "owner decision: first year given free");
               * checks every count and value, then commits.
             After the commit it reads both rows again and GETs the mandate at Cashfree: still ACTIVE, next_schedule_date
             unchanged. Only then it prints FIX_VERIFIED. A run after a successful one changes nothing and verifies.

It never writes to Cashfree (GET only, through the report's cashfree_get), never cancels or touches the mandate, and
never creates an order, invoice, payment, credit note or earning: the only writes are the two UPDATEs and the two audit
INSERTs below. The log is public: labels, dates and counts only, never an id, a name, an email, a key or a Cashfree id.
"""
import datetime as dt
import importlib.util
import json
import re
import sys

REPORT_PATH = "scripts/aws/billing-unpaid-mandates-report-remote.py"
ADVISORY_LOCK = "sea-n-shore-billing-first-year-free-fix"
# 1 Dec 2027, start of the day in India: what "paid through 1 December 2027" means for the app (it shows dates in IST).
PAID_THROUGH = "2027-12-01T00:00:00+05:30"
RENEWAL_GRACE_DAYS = 3
# plans.ts autoRenewAccessUntil(paid through) = paid through + RENEWAL_GRACE_DAYS.
ACCESS_UNTIL = "2027-12-04T00:00:00+05:30"
EXPECTED_NEXT_SCHEDULE_IST = "2027-12-01"
REASON = "owner decision: first year given free"
CHECKOUT_ACTION = "first_year_given_free"
ACCESS_ACTION = "access_extended_first_year_free"
REVIVABLE_ACCESS = ("active", "trialing", "past_due", "expired")
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

assert (dt.datetime.fromisoformat(ACCESS_UNTIL) - dt.datetime.fromisoformat(PAID_THROUGH)
        == dt.timedelta(days=RENEWAL_GRACE_DAYS)), "access end = paid through + renewal grace"


def load_report():
    spec = importlib.util.spec_from_file_location("billing_unpaid_mandates_report", REPORT_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


report = load_report()
aws = report.aws
utc_minute = report.utc_minute


class Refused(Exception):
    """A pre-state that is not exactly the expected one. The code is printed; the transaction is rolled back."""


# Refusals raised after the commit: the change is in, but the final check did not hold.
AFTER_COMMIT = ("not_verified", "cashfree_changed")


def minute_of(text):
    return dt.datetime.fromisoformat(text).astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


def plan_lines():
    return [
        "BILLING_FIRST_YEAR_FREE_FIX plan (reads nothing: no database, no Cashfree, no secret)",
        "FIRST_YEAR_FREE_SELECTOR one Organization Pro yearly plain purchase approved on 1 Dec 2026 (IST): production, "
        "no trial, no coupon, no start date, Cashfree charging by itself, no successful charge",
        "FIRST_YEAR_FREE_REQUIRES matches=1 checkout=active cancelled=no paid_through_at=none charges_succeeded=0 "
        "access_row=1 (this mandate, this organization) other_current_access=0 cashfree_status=ACTIVE "
        f"cashfree_next_schedule_date_ist={EXPECTED_NEXT_SCHEDULE_IST} cashfree_charges_succeeded=0",
        f"FIRST_YEAR_FREE_WOULD_SET checkout.paid_through_at={PAID_THROUGH} ({minute_of(PAID_THROUGH)}) "
        "checkout.next_charge_at=<Cashfree next_schedule_date>",
        f"FIRST_YEAR_FREE_WOULD_SET access.status=active access.period_ends_at={ACCESS_UNTIL} "
        f"({minute_of(ACCESS_UNTIL)}) access.cancel_at_period_end=false: access through 1 Dec 2027 "
        f"(+{RENEWAL_GRACE_DAYS} days renewal grace)",
        f"FIRST_YEAR_FREE_WOULD_WRITE audit_rows=2 actor=admin actions={CHECKOUT_ACTION},{ACCESS_ACTION} "
        f'reason="{REASON}"',
        "FIRST_YEAR_FREE_NEVER cashfree_writes=0 mandate_changes=0 orders=0 invoices=0 payments=0 credit_notes=0 "
        "earnings=0",
        "BILLING_FIRST_YEAR_FREE_FIX_PLAN_ONLY_NO_CHANGE",
    ]


# ---------------------------------------------------------------- statements

CASE_ROW = (
    "select c.id::text as checkout, c.company_id::text as company, c.provider_subscription_id as ref, "
    "c.provider_environment as env, c.status, (c.cancelled_at is null) as not_cancelled, "
    "c.amount_minor::text as paise, "
    f"coalesce({utc_minute('c.paid_through_at')}, 'none') as paid_through_at, "
    f"coalesce({utc_minute('c.next_charge_at')}, 'none') as next_charge_at, "
    f"coalesce(c.paid_through_at = timestamptz '{PAID_THROUGH}', false) as paid_through_is_target "
    f"from public.subscription_checkouts c where {report.CASE_WHERE} for update of c"
)
SUBJECT_LOCK = "select pg_advisory_xact_lock(hashtextextended('billing:company:' || cast(:company as text), 0))"
ACCESS_ROW = (
    "select a.id::text as access, a.company_id::text as company, a.plan_code as plan, a.status, "
    "a.cancel_at_period_end as cancel_at_end, "
    f"coalesce({utc_minute('a.current_period_ends_at')}, 'none') as ends_at, "
    f"coalesce(a.current_period_ends_at = timestamptz '{ACCESS_UNTIL}', false) as ends_is_target, "
    f"coalesce(a.current_period_ends_at < timestamptz '{ACCESS_UNTIL}', false) as ends_before_target, "
    "(select count(*)::int from public.account_subscriptions o where o.company_id = a.company_id and o.id <> a.id "
    "and o.status in ('trialing', 'active', 'past_due')) as other_current "
    "from public.account_subscriptions a where a.billing_provider = 'cashfree' "
    "and a.provider_subscription_id = cast(:ref as text) for update of a"
)
UPDATE_CHECKOUT = (
    f"update public.subscription_checkouts set paid_through_at = timestamptz '{PAID_THROUGH}', "
    "next_charge_at = cast(:next as timestamptz), updated_at = now() "
    "where id = cast(:checkout as uuid) and status = 'active' and cancelled_at is null and paid_through_at is null"
)
UPDATE_ACCESS = (
    f"update public.account_subscriptions set status = 'active', current_period_ends_at = timestamptz '{ACCESS_UNTIL}', "
    "cancel_at_period_end = false, updated_at = now() "
    "where id = cast(:access as uuid) and billing_provider = 'cashfree' and provider_subscription_id = cast(:ref as text)"
)
AUDIT_COLUMNS = ("insert into public.payment_audit_events (actor_type, actor_profile_id, subject_type, subject_id, "
                 "action, from_status, to_status, amount_minor, currency, provider, provider_reference, details) ")
AUDIT_CHECKOUT = AUDIT_COLUMNS + (
    f"values ('admin', null, 'subscription_checkout', cast(:checkout as text), '{CHECKOUT_ACTION}', 'active', 'active', "
    "cast(:paise as bigint), 'INR', 'cashfree', cast(:ref as text), jsonb_build_object("
    "'companyId', cast(:company as text), 'plan', 'organization_pro', 'interval', 'year', "
    f"'reason', '{REASON}', 'source', 'data_fix', "
    f"'paidThroughAt', '{PAID_THROUGH}', 'previousPaidThroughAt', null, "
    "'nextChargeAt', cast(:next as text), 'previousNextChargeAt', cast(:previous_next as text)))"
)
AUDIT_ACCESS = AUDIT_COLUMNS + (
    "values ('admin', null, 'account_subscription', cast(:access as text), "
    f"'{ACCESS_ACTION}', cast(:previous_status as text), 'active', null, null, 'cashfree', cast(:ref as text), "
    "jsonb_build_object('companyId', cast(:company as text), 'plan', 'organization_pro', "
    f"'periodEndsAt', '{ACCESS_UNTIL}', 'previousPeriodEndsAt', cast(:previous_ends as text), "
    f"'cancelAtPeriodEnd', false, 'renewalGraceDays', {RENEWAL_GRACE_DAYS}, "
    f"'reason', '{REASON}', 'source', 'data_fix'))"
)
AUDIT_COUNT = (
    "select count(*)::int as n from public.payment_audit_events where provider_reference = cast(:ref as text) "
    f"and action in ('{CHECKOUT_ACTION}', '{ACCESS_ACTION}') and details ->> 'source' = 'data_fix'"
)
# Read after the commit, by the selector only (no ids).
VERIFY_AFTER = (
    f"select coalesce(c.paid_through_at = timestamptz '{PAID_THROUGH}', false) as paid_through_is_target, "
    f"coalesce({utc_minute('c.paid_through_at')}, 'none') as paid_through_at, "
    f"coalesce({utc_minute('c.next_charge_at')}, 'none') as next_charge_at, c.status, "
    f"coalesce((select a.status {report.ACCESS_ROW}), 'none') as access_status, "
    f"coalesce((select a.current_period_ends_at = timestamptz '{ACCESS_UNTIL}' {report.ACCESS_ROW}), false) "
    "as access_is_target, "
    f"coalesce((select {utc_minute('a.current_period_ends_at')} {report.ACCESS_ROW}), 'none') as access_ends_at, "
    f"coalesce((select a.cancel_at_period_end {report.ACCESS_ROW}), true) as cancel_at_end "
    f"from public.subscription_checkouts c where {report.CASE_WHERE}"
)
WRITES = (UPDATE_CHECKOUT, UPDATE_ACCESS, AUDIT_CHECKOUT, AUDIT_ACCESS)


# ---------------------------------------------------------------- Data API

class Database:
    """One read-write Data API transaction. Values travel as named parameters, never in the SQL text or the log."""

    def __init__(self):
        credentials = report.cluster_credentials()
        if not credentials:
            raise RuntimeError("cluster")
        self.arn, self.secret = credentials
        self.base = ["--resource-arn", self.arn, "--secret-arn", self.secret, "--database", report.DATABASE]
        tx = aws("rds-data", "begin-transaction", *self.base)
        if not tx:
            raise RuntimeError("begin")
        self.txid = tx["transactionId"]
        self.committed = False

    def run(self, sql, params=None, rows=True):
        args = [*self.base, "--transaction-id", self.txid, "--sql", sql]
        if rows:
            args += ["--format-records-as", "JSON"]
        if params:
            args += ["--parameters", json.dumps([{"name": name, "value": {"stringValue": value}}
                                                 for name, value in params.items()])]
        result = aws("rds-data", "execute-statement", *args)
        if result is None:
            raise RuntimeError("statement")
        return result

    def lock(self, sql, params=None):
        """An advisory lock (it returns void, so no records are formatted)."""
        assert sql.startswith("select pg_advisory_xact_lock("), "locks only"
        self.run(sql, params, rows=False)

    def select(self, sql, params=None):
        return json.loads(self.run(sql, params).get("formattedRecords") or "[]")

    def write(self, sql, params):
        """One UPDATE or INSERT that must change exactly one row."""
        assert sql in WRITES, "only the four approved writes"
        if self.run(sql, params, rows=False).get("numberOfRecordsUpdated") != 1:
            raise Refused("write_count")

    def commit(self):
        if aws("rds-data", "commit-transaction", "--resource-arn", self.arn, "--secret-arn", self.secret,
               "--transaction-id", self.txid) is None:
            raise RuntimeError("commit")
        self.committed = True

    def close(self):
        if not self.committed:
            # rollback-transaction takes no --database.
            aws("rds-data", "rollback-transaction", "--resource-arn", self.arn, "--secret-arn", self.secret,
                "--transaction-id", self.txid)


# ---------------------------------------------------------------- Cashfree (GET only, through the report)

def cashfree_state(keys, ref):
    """(status, next_schedule_date as given, its IST date, charges Cashfree reports as successful). Refuses when
    Cashfree cannot be read or describes another mandate."""
    status, body = report.cashfree_get(keys, ref)
    if status != 200 or not isinstance(body, dict):
        raise Refused("cashfree_unreadable")
    fields = report.subscription_fields(body)
    if fields["subscription_id"] != ref:
        raise Refused("cashfree_other_mandate")
    status, payments_body = report.cashfree_get(keys, ref, "/payments")
    payments = report.payments_list(payments_body) if status == 200 else None
    if payments is None:
        raise Refused("cashfree_payments_unreadable")
    charges = sum(1 for p in payments if str(report.record(p).get("payment_type") or "").upper() != "AUTH"
                  and str(report.record(p).get("payment_status") or "").upper() == "SUCCESS")
    next_schedule = fields["next_schedule_date"]
    return fields["status"], next_schedule, report.ist_date(next_schedule), charges


# ---------------------------------------------------------------- fix-once

def flag(row, name):
    value = row.get(name)
    if not isinstance(value, bool):
        raise ValueError("not a flag")
    return value


def fix_once(lines):
    """Appends its lines to `lines` as it goes, so a refusal still shows what was found."""
    lines.append("BILLING_FIRST_YEAR_FREE_FIX fix-once (labels, dates and counts only)")
    keys = report.cashfree_keys()
    if not keys:
        raise Refused("cashfree_keys")
    db = Database()
    try:
        db.run("SET LOCAL statement_timeout = '30s'", rows=False)
        db.lock(f"select pg_advisory_xact_lock(hashtext('{ADVISORY_LOCK}')::bigint)")
        found = db.select(CASE_ROW)
        lines.append(f"FIRST_YEAR_FREE_MATCHES n={len(found)}")
        if len(found) != 1:
            raise Refused(f"matches_{min(len(found), 9)}")
        company = found[0].get("company")
        if not isinstance(company, str) or not UUID.match(company):
            raise Refused("not_an_organization")
        # The billing ledger's own subject lock (subscription-store.ts lockSubject), then the row again, as it does.
        db.lock(SUBJECT_LOCK, {"company": company})
        found = db.select(CASE_ROW)
        if len(found) != 1 or found[0].get("company") != company:
            raise Refused("changed_under_lock")
        case = found[0]
        checkout, ref = case.get("checkout"), case.get("ref")
        if not isinstance(checkout, str) or not UUID.match(checkout) or not isinstance(ref, str) \
                or not report.PROVIDER_REF.match(ref):
            raise Refused("checkout_row")
        if case.get("status") != "active":
            raise Refused("checkout_not_active")
        if not flag(case, "not_cancelled"):
            raise Refused("checkout_cancelled")
        if case.get("env") != keys["environment"]:
            raise Refused("environment_mismatch")
        if not isinstance(case.get("paise"), str) or not re.fullmatch(r"[1-9][0-9]{0,11}", case["paise"]):
            raise Refused("checkout_amount")

        access_rows = db.select(ACCESS_ROW, {"ref": ref})
        if len(access_rows) != 1:
            raise Refused(f"access_rows_{min(len(access_rows), 9)}")
        access = access_rows[0]
        if access.get("company") != company or access.get("plan") != "organization_pro" \
                or not isinstance(access.get("access"), str) or not UUID.match(access["access"]):
            raise Refused("access_row_mismatch")
        if access.get("status") not in REVIVABLE_ACCESS:
            raise Refused("access_status")
        if report.count(access.get("other_current")) != 0:
            raise Refused("other_current_access")

        cf_status, cf_next, cf_next_ist, cf_charges = cashfree_state(keys, ref)
        lines.append(
            f"FIRST_YEAR_FREE_BEFORE checkout=active paid_through_at={report.db_minute(case.get('paid_through_at'))} "
            f"next_charge_at={report.db_minute(case.get('next_charge_at'))} "
            f"access_status={report.label(access.get('status'), report.LOWER_LABEL)} "
            f"access_ends_at={report.db_minute(access.get('ends_at'))} "
            f"cancel_at_period_end={'true' if flag(access, 'cancel_at_end') else 'false'} "
            f"cashfree_status={report.label(cf_status, report.UPPER_LABEL)} "
            f"cashfree_next_schedule_date={report.shown_time(cf_next)} cashfree_next_schedule_date_ist={cf_next_ist or 'none'} "
            f"cashfree_charges_succeeded={cf_charges}")
        if cf_status != "ACTIVE":
            raise Refused("cashfree_not_active")
        if cf_next_ist != EXPECTED_NEXT_SCHEDULE_IST:
            raise Refused("cashfree_next_schedule_date")
        if cf_charges != 0:
            raise Refused("cashfree_charge_succeeded")

        already = flag(case, "paid_through_is_target") and flag(access, "ends_is_target") \
            and access.get("status") == "active" and not flag(access, "cancel_at_end")
        if already:
            lines.append("FIX_ALREADY_APPLIED")
        else:
            if case.get("paid_through_at") != "none":
                raise Refused("paid_through_already_set")
            if not flag(access, "ends_before_target"):
                raise Refused("access_already_longer")
            next_at = report.parse_time(cf_next)
            params = {"checkout": checkout, "access": access["access"], "company": company, "ref": ref,
                      "paise": case["paise"], "next": next_at.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                      "previous_next": case.get("next_charge_at"), "previous_status": access["status"],
                      "previous_ends": access.get("ends_at")}
            audits_before = report.count(db.select(AUDIT_COUNT, {"ref": ref})[0].get("n"))
            if audits_before != 0:
                raise Refused("audit_rows_exist")
            db.write(UPDATE_CHECKOUT, {k: params[k] for k in ("checkout", "next")})
            db.write(UPDATE_ACCESS, {k: params[k] for k in ("access", "ref")})
            db.write(AUDIT_CHECKOUT, {k: params[k] for k in ("checkout", "paise", "ref", "company", "next", "previous_next")})
            db.write(AUDIT_ACCESS, {k: params[k] for k in ("access", "previous_status", "ref", "company", "previous_ends")})
            check = db.select(VERIFY_AFTER)
            audits_after = report.count(db.select(AUDIT_COUNT, {"ref": ref})[0].get("n"))
            if len(check) != 1 or not flag(check[0], "paid_through_is_target") or not flag(check[0], "access_is_target") \
                    or check[0].get("access_status") != "active" or flag(check[0], "cancel_at_end") or audits_after != 2:
                raise Refused("check_before_commit")
            db.commit()
            lines.append("FIRST_YEAR_FREE_CHANGED checkouts=1 access_rows=1 audit_rows=2 cashfree_writes=0")
    finally:
        db.close()

    # After the commit (or on a repeat run): the rows as stored, and the mandate at Cashfree unchanged.
    after = report.sql_rows([VERIFY_AFTER])
    if after is None or len(after[0]) != 1:
        raise RuntimeError("verify_read")
    row = after[0][0]
    if not flag(row, "paid_through_is_target") or not flag(row, "access_is_target") \
            or row.get("access_status") != "active" or flag(row, "cancel_at_end") or row.get("status") != "active":
        raise Refused("not_verified")
    lines.append(
        f"FIRST_YEAR_FREE_AFTER paid_through_at={report.db_minute(row.get('paid_through_at'))} "
        f"next_charge_at={report.db_minute(row.get('next_charge_at'))} access_status=active "
        f"access_ends_at={report.db_minute(row.get('access_ends_at'))} cancel_at_period_end=false: "
        f"access through 1 Dec 2027 (+{RENEWAL_GRACE_DAYS} days renewal grace)")
    status_after, next_after, _, charges_after = cashfree_state(keys, ref)
    unchanged = status_after == "ACTIVE" and next_after == cf_next
    lines.append(f"FIRST_YEAR_FREE_CASHFREE_AFTER status={report.label(status_after, report.UPPER_LABEL)} "
                 f"next_schedule_date={report.shown_time(next_after)} unchanged={'true' if unchanged else 'false'} "
                 f"charges_succeeded={charges_after}")
    if not unchanged:
        raise Refused("cashfree_changed")
    lines.append("FIX_VERIFIED")


def main(argv):
    if argv[1:] == ["--plan"]:
        print("\n".join(plan_lines()))
        return 0
    if argv[1:] != ["fix-once"]:
        print("BILLING_FIRST_YEAR_FREE_FIX=FAIL stage=arguments")
        return 1
    lines = []
    try:
        fix_once(lines)
    except Refused as refusal:
        lines.append(f"BILLING_FIRST_YEAR_FREE_FIX=NOT_VERIFIED reason={refusal}"
                     if str(refusal) in AFTER_COMMIT
                     else f"BILLING_FIRST_YEAR_FREE_FIX=REFUSED reason={refusal} (rolled back; nothing changed)")
        print("\n".join(lines))
        return 1
    except (RuntimeError, ValueError, TypeError, AttributeError, KeyError, IndexError) as error:
        stage = str(error) if isinstance(error, RuntimeError) and re.fullmatch(r"[a-z_]{1,20}", str(error)) else "content"
        lines.append(f"BILLING_FIRST_YEAR_FREE_FIX=FAIL stage={stage}")
        print("\n".join(lines))
        return 1
    print("\n".join(lines))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except Exception:  # noqa: BLE001 - the public log gets the stage only
        print("BILLING_FIRST_YEAR_FREE_FIX=FAIL stage=unexpected")
        sys.exit(1)
