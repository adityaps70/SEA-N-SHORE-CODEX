#!/usr/bin/env python3
"""Owner (31 Dec): the read-only report on plain purchases that were approved but never charged, for an owner-approved
arm on 2 January. Runs on the bootstrap host through SSM (scripts/aws/billing-unpaid-mandates-report.sh, report-once
only).

A plain purchase (no trial, no coupon, no plan starting later, Cashfree charging by itself) was created at Cashfree with
no subscription_first_charge_time, so Cashfree scheduled its first charge one whole interval after approval. This report
shows how many such mandates exist and what Cashfree has scheduled for them, and one case in detail: one Organization
Pro yearly plain purchase approved on 1 Dec 2026.

Reads only:
  * the database, through the RDS Data API in ONE transaction: SET TRANSACTION READ ONLY, SET LOCAL statement_timeout,
    the SELECT statements, then a rollback. Nothing is written;
  * the Cashfree keys (Secrets Manager, one get-secret-value; never printed);
  * Cashfree, with GET only: GET /subscriptions/{id} and GET /subscriptions/{id}/payments. Nothing at Cashfree changes.

The repository and its Actions logs are public: every line carries labels, dates and counts only, never an id, a
name, an email, a phone number or a Cashfree id. Labels are checked against fixed patterns before they are printed;
anything else prints as "other".

scripts/aws/billing-first-year-free-fix-remote.py loads this file for the case selector and the Cashfree reads, so the
data fix selects exactly the checkout this report describes.
"""
import datetime as dt
import decimal
import json
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

REGION = "ap-south-1"
CLUSTER_ID = "sea-n-shore-staging-aurora"
DATABASE = "sea_n_shore"
# trial_until (0121) is the newest column the statements read.
REQUIRED_MIGRATION = "0121_trial_terms"
CASHFREE_SECRET_ID = "sea-n-shore/staging/cashfree"
CASHFREE_BASES = {"sandbox": "https://sandbox.cashfree.com/pg", "production": "https://api.cashfree.com/pg"}
CASHFREE_API_VERSION = "2026-01-01"
# At most this many mandates are read at Cashfree (two GETs each at most); the rest count as not read.
MAX_CASHFREE_READS = 200
MAX_CASE_PAYMENTS = 24
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))

ENVIRONMENTS = {"sandbox", "production"}
LOWER_LABEL = re.compile(r"^[a-z][a-z_]{0,39}$")
UPPER_LABEL = re.compile(r"^[A-Za-z][A-Za-z_]{0,39}$")
PROVIDER_REF = re.compile(r"^[A-Za-z0-9._ -]{1,250}$")
# A date or time as Cashfree (or the database) writes it; anything else prints as "other".
TIME_TEXT = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:[T ][0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,6})?)?)?"
                       r"(?:Z|[+-][0-9]{2}:?[0-9]{2})?$")
DB_MINUTE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}Z$")
DB_DATE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")

# Approved (Cashfree accepted the mandate) and still open here.
APPROVED_STATUSES = ("active", "on_hold", "paused")
CURRENT_ACCESS_STATUSES = ("trialing", "active", "past_due")
# The audit actions that hand a mandate's access row out (subscription-ledger.ts attachAccess).
ACCESS_GRANT_ACTIONS = ("access_started", "access_restored", "access_linked_to_mandate")


def _listed(values):
    return ", ".join(f"'{value}'" for value in values)


# A plain purchase, approved, never charged: no trial, no coupon (neither free time, nor a discount, nor any coupon
# redemption), no plan starting later, Cashfree charging by itself (not merchant mode), and no successful CHARGE.
PLAIN_UNPAID_WHERE = (
    f"c.status in ({_listed(APPROVED_STATUSES)}) and c.trial_until is null and c.coupon_free_until is null "
    "and c.starts_at is null and coalesce(c.charge_mode, 'auto') = 'auto' "
    "and not exists (select 1 from public.plan_coupon_redemptions r where r.checkout_id = c.id) "
    "and not exists (select 1 from public.subscription_payments s where s.checkout_id = c.id "
    "and s.payment_type = 'CHARGE' and s.status = 'success')"
)
# The one case: one Organization Pro yearly plain purchase approved on 1 Dec 2026 (India time), in production.
CASE_WHERE = (
    "c.provider_environment = 'production' and c.plan_code = 'organization_pro' and c.billing_interval = 'year' "
    "and (c.activated_at at time zone 'Asia/Kolkata')::date = date '2026-12-01' and " + PLAIN_UNPAID_WHERE
)


def utc_minute(column):
    return f"to_char({column} at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI\"Z\"')"


# The mandate's own access row (one at most: account_subscriptions_provider_subscription_uq), latest first.
ACCESS_ROW = ("from public.account_subscriptions a where a.billing_provider = 'cashfree' "
              "and a.provider_subscription_id = c.provider_subscription_id order by a.updated_at desc, a.id desc limit 1")

STATEMENT_NAMES = ["unpaid", "case", "case_payments"]


def statements():
    """The read-only statements. Only "unpaid" and "case" select the Cashfree subscription reference ("ref"): it is
    used for the GETs and never printed."""
    return {
        "unpaid": (
            "select c.provider_environment as env, c.plan_code as plan, c.billing_interval as every, "
            "coalesce(c.payment_method, 'none') as method, "
            "coalesce(to_char(c.activated_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD'), 'none') as approved, "
            "exists (select 1 from public.account_subscriptions a where a.billing_provider = 'cashfree' "
            "and a.provider_subscription_id = c.provider_subscription_id "
            f"and a.status in ({_listed(CURRENT_ACCESS_STATUSES)}) "
            "and (a.current_period_ends_at is null or a.current_period_ends_at > now())) as has_access, "
            "(select count(*)::int from public.payment_audit_events e where e.subject_type = 'account_subscription' "
            f"and e.provider_reference = c.provider_subscription_id and e.action in ({_listed(ACCESS_GRANT_ACTIONS)})) "
            "as access_grants, "
            "c.provider_subscription_id as ref "
            f"from public.subscription_checkouts c where {PLAIN_UNPAID_WHERE} "
            "order by c.provider_environment, c.plan_code, c.billing_interval, c.activated_at"
        ),
        "case": (
            "select c.provider_environment as env, c.status, coalesce(c.provider_status, 'none') as cashfree_here, "
            "coalesce(c.payment_method, 'none') as method, "
            f"coalesce({utc_minute('c.next_charge_at')}, 'none') as next_charge_at, "
            f"coalesce({utc_minute('c.paid_through_at')}, 'none') as paid_through_at, "
            f"coalesce((select {utc_minute('a.current_period_ends_at')} {ACCESS_ROW}), 'none') as access_ends_at, "
            f"coalesce((select a.status {ACCESS_ROW}), 'none') as access_status, "
            "c.provider_subscription_id as ref "
            f"from public.subscription_checkouts c where {CASE_WHERE}"
        ),
        # The payments we recorded for the case (printed only when exactly one checkout matches).
        "case_payments": (
            "select p.payment_type as kind, p.status, p.amount_minor as paise, "
            f"coalesce({utc_minute('p.scheduled_for')}, 'none') as scheduled, "
            f"coalesce({utc_minute('p.paid_at')}, 'none') as paid, {utc_minute('p.created_at')} as recorded "
            "from public.subscription_payments p join public.subscription_checkouts c on c.id = p.checkout_id "
            f"where {CASE_WHERE} order by p.created_at"
        ),
    }


def aws(service, action, *args):
    """One AWS CLI call; None when it fails. Nothing from the call is ever printed."""
    command = ["aws", service, action, *[str(a) for a in args], "--region", REGION, "--output", "json"]
    try:
        done = subprocess.run(command, text=True, capture_output=True, timeout=300)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if done.returncode != 0:
        return None
    return json.loads(done.stdout) if done.stdout.strip() else {}


def cluster_credentials():
    cluster = ((aws("rds", "describe-db-clusters", "--db-cluster-identifier", CLUSTER_ID) or {}).get("DBClusters")
               or [{}])[0]
    arn, secret = cluster.get("DBClusterArn"), (cluster.get("MasterUserSecret") or {}).get("SecretArn")
    return (arn, secret) if arn and secret else None


def sql_rows(statement_list):
    """Runs the statements in ONE READ ONLY transaction (30 s per statement), then rolls back. Rows per statement."""
    credentials = cluster_credentials()
    if not credentials:
        return None
    arn, secret = credentials
    base = ["--resource-arn", arn, "--secret-arn", secret, "--database", DATABASE]
    tx = aws("rds-data", "begin-transaction", *base)
    if not tx:
        return None
    txid = tx["transactionId"]
    results = []
    try:
        if aws("rds-data", "execute-statement", *base, "--transaction-id", txid, "--sql",
               "SET TRANSACTION READ ONLY") is None:
            return None
        if aws("rds-data", "execute-statement", *base, "--transaction-id", txid, "--sql",
               "SET LOCAL statement_timeout = '30s'") is None:
            return None
        for statement in statement_list:
            assert re.match(r"^\s*(select|with)\b", statement, re.I), "read-only statements only"
            assert not re.search(r";\s*\S", statement), "one statement at a time"
            result = aws("rds-data", "execute-statement", *base, "--transaction-id", txid, "--sql", statement,
                         "--format-records-as", "JSON")
            if result is None:
                return None
            results.append(json.loads(result.get("formattedRecords") or "[]"))
    finally:
        # rollback-transaction takes no --database.
        aws("rds-data", "rollback-transaction", "--resource-arn", arn, "--secret-arn", secret, "--transaction-id", txid)
    return results


# ---------------------------------------------------------------- Cashfree (GET only)

def cashfree_keys():
    """{"environment", "client_id", "client_secret"} from the app's Cashfree secret, or None. Never printed."""
    value = aws("secretsmanager", "get-secret-value", "--secret-id", CASHFREE_SECRET_ID, "--query", "SecretString")
    if not isinstance(value, str):
        return None
    try:
        parsed = json.loads(value)
    except ValueError:
        return None
    if not isinstance(parsed, dict):
        return None
    client_id = str(parsed.get("client_id") or parsed.get("clientId") or "").strip()
    client_secret = str(parsed.get("client_secret") or parsed.get("clientSecret") or "").strip()
    environment = str(parsed.get("environment") or parsed.get("cashfree_environment") or "sandbox").strip().lower()
    environment = {"test": "sandbox", "prod": "production", "live": "production"}.get(environment, environment)
    if environment not in ENVIRONMENTS or not re.fullmatch(r"[A-Za-z0-9_-]{3,100}", client_id) or not client_secret:
        return None
    return {"environment": environment, "client_id": client_id, "client_secret": client_secret}


def cashfree_get(keys, ref, suffix=""):
    """GET {base}/subscriptions/{ref}{suffix}; (http status or None, parsed body or None). GET is the only method."""
    if suffix not in ("", "/payments") or not isinstance(ref, str) or not PROVIDER_REF.match(ref):
        return None, None
    url = f"{CASHFREE_BASES[keys['environment']]}/subscriptions/{urllib.parse.quote(ref, safe='')}{suffix}"
    headers = {"Accept": "application/json", "x-api-version": CASHFREE_API_VERSION,
               "x-client-id": keys["client_id"], "x-client-secret": keys["client_secret"]}
    for attempt in range(3):
        try:
            request = urllib.request.Request(url, headers=headers, method="GET")
            with urllib.request.urlopen(request, timeout=20) as response:
                return response.status, json.loads(response.read().decode() or "null")
        except urllib.error.HTTPError as error:
            if error.code == 429 and attempt < 2:
                time.sleep(2)
                continue
            return error.code, None
        except (urllib.error.URLError, OSError, ValueError):
            if attempt < 2:
                time.sleep(1)
                continue
            return None, None
    return None, None


def record(value):
    return value if isinstance(value, dict) else {}


def subscription_fields(body):
    """What the report and the fix use from GET /subscriptions/{id} (the API returns the entity flat)."""
    details = {**record(body), **record(record(body).get("subscription_details"))}
    authorization = {**record(details.get("authorisation_details")), **record(details.get("authorization_details"))}
    return {
        "status": details.get("subscription_status"),
        "first_charge_time": details.get("subscription_first_charge_time"),
        "next_schedule_date": details.get("next_schedule_date"),
        "method": method_label(authorization.get("payment_method") or authorization.get("payment_group")),
        "authorization": authorization.get("authorization_status"),
        "subscription_id": details.get("subscription_id"),
    }


def payments_list(body):
    if isinstance(body, list):
        return body
    data = record(body).get("data")
    return data if isinstance(data, list) else None


def method_label(value):
    """upi, card, enach or pnach (subscription-ledger normalizePaymentMethod); "other" or "none" otherwise. A card or
    bank object is never printed: only the name of its kind."""
    raw = value if isinstance(value, str) else next(iter(value), None) if isinstance(value, dict) else None
    if not isinstance(raw, str) or not raw:
        return "none"
    lower = raw.lower()
    if "upi" in lower:
        return "upi"
    if "pnach" in lower or "physical" in lower:
        return "pnach"
    if "nach" in lower or "mandate" in lower or "bank" in lower:
        return "enach"
    if "card" in lower:
        return "card"
    return "other"


# ---------------------------------------------------------------- dates, labels, counts

def parse_time(value):
    """A Cashfree date or time as an aware datetime, read the way the app's Date.parse reads it on a UTC server
    (a date alone, or a time without an offset, is UTC). None for anything else."""
    if not isinstance(value, str) or not TIME_TEXT.match(value.strip()):
        return None
    text = value.strip().replace(" ", "T")
    if len(text) == 10:
        text += "T00:00:00"
    text = re.sub(r"Z$", "+00:00", text)
    text = re.sub(r"([+-][0-9]{2})([0-9]{2})$", r"\1:\2", text)
    try:
        parsed = dt.datetime.fromisoformat(text)
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=dt.timezone.utc)


def ist_date(value):
    parsed = parse_time(value)
    return parsed.astimezone(IST).date().isoformat() if parsed else None


def shown_time(value):
    """A date or time exactly as given when it looks like one; "none" when absent; "other" otherwise."""
    if value is None or value == "":
        return "none"
    return value.strip() if isinstance(value, str) and TIME_TEXT.match(value.strip()) else "other"


def db_minute(value):
    if value == "none" or (isinstance(value, str) and DB_MINUTE.match(value)):
        return value
    raise ValueError("not a minute")


def label(value, pattern):
    return value if isinstance(value, str) and pattern.match(value) else "other"


def env_label(value):
    return value if value in ENVIRONMENTS else "other"


def count(value):
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError("not a count")
    return value


def rupees_from_paise(paise):
    if isinstance(paise, bool) or not isinstance(paise, int):
        raise ValueError("not an amount")
    return f"{decimal.Decimal(paise) / 100:.2f}"


def rupees_from_cashfree(amount):
    """Cashfree's payment_amount (rupees, a number or a string); "other" when it is not an amount."""
    if isinstance(amount, bool) or not isinstance(amount, (int, float, str)):
        return "none" if amount is None else "other"
    try:
        value = decimal.Decimal(str(amount).strip())
    except decimal.InvalidOperation:
        return "other"
    if not value.is_finite() or value < 0 or value > 10_000_000:
        return "other"
    return f"{value:.2f}"


# ---------------------------------------------------------------- the report

def unpaid_lines(rows, schedules):
    """Grouped lines from the per-mandate rows. schedules[i] is the IST date of Cashfree's next_schedule_date for
    rows[i] (None when not read or not given), and read[i] whether Cashfree was read for it."""
    groups = {}
    for row, (read, schedule) in zip(rows, schedules):
        approved = row.get("approved")
        if approved != "none" and not (isinstance(approved, str) and DB_DATE.match(approved)):
            raise ValueError("not a date")
        if not isinstance(row.get("has_access"), bool):
            raise ValueError("not a flag")
        key = (env_label(row.get("env")), label(row.get("plan"), LOWER_LABEL), label(row.get("every"), LOWER_LABEL),
               label(row.get("method"), LOWER_LABEL))
        group = groups.setdefault(key, {"n": 0, "approved": [], "schedule": [], "read": 0, "access": 0, "multi": 0})
        group["n"] += 1
        if approved != "none":
            group["approved"].append(approved)
        if schedule:
            group["schedule"].append(schedule)
        group["read"] += 1 if read else 0
        group["access"] += 1 if row["has_access"] else 0
        group["multi"] += 1 if count(row.get("access_grants")) > 1 else 0
    lines = []
    total = {"n": 0, "read": 0, "access": 0, "multi": 0}
    for key in sorted(groups):
        group = groups[key]
        approved, schedule = sorted(group["approved"]), sorted(group["schedule"])
        lines.append(
            f"BILL_UNPAID {key[0]} {key[1]} {key[2]} method={key[3]} n={group['n']} "
            f"approved_first={approved[0] if approved else 'none'} approved_last={approved[-1] if approved else 'none'} "
            f"next_schedule_first={schedule[0] if schedule else 'none'} "
            f"next_schedule_last={schedule[-1] if schedule else 'none'} cashfree_read={group['read']} "
            f"with_access={group['access']} waiting_access_more_than_once={group['multi']}")
        for name in total:
            total[name] += group[name]
    lines = lines or ["BILL_UNPAID none"]
    lines.append(f"BILL_UNPAID_TOTAL n={total['n']} cashfree_read={total['read']} with_access={total['access']} "
                 f"waiting_access_more_than_once={total['multi']}")
    return lines


def case_cashfree_lines(subscription, payments):
    """The case as Cashfree returns it: subscription (None when not read) and payments (None when not read)."""
    lines = []
    if subscription is None:
        lines.append("BILL_CASE_CASHFREE unavailable")
    else:
        fields = subscription_fields(subscription)
        lines.append(
            f"BILL_CASE_CASHFREE status={label(fields['status'], UPPER_LABEL)} "
            f"first_charge_time={shown_time(fields['first_charge_time'])} "
            f"next_schedule_date={shown_time(fields['next_schedule_date'])} "
            f"next_schedule_date_ist={ist_date(fields['next_schedule_date']) or 'none'} "
            f"authorization_method={fields['method']} authorization_status={label(fields['authorization'], UPPER_LABEL)}")
    if payments is None:
        lines.append("BILL_CASE_CASHFREE_PAYMENTS unavailable")
        return lines
    lines.append(f"BILL_CASE_CASHFREE_PAYMENTS n={len(payments)}")
    for payment in payments[:MAX_CASE_PAYMENTS]:
        payment = record(payment)
        kind = str(payment.get("payment_type") or "").upper()
        lines.append(
            f"BILL_CASE_CASHFREE_PAYMENT type={label(kind, UPPER_LABEL) if kind else 'none'} "
            f"status={label(str(payment.get('payment_status') or '').upper(), UPPER_LABEL)} "
            f"rupees={rupees_from_cashfree(payment.get('payment_amount'))} "
            f"scheduled={shown_time(payment.get('payment_schedule_date'))} "
            f"initiated={shown_time(payment.get('payment_initiated_date'))} "
            f"completed={shown_time(payment.get('payment_completion_time'))}")
    if len(payments) > MAX_CASE_PAYMENTS:
        lines.append("BILL_CASE_CASHFREE_PAYMENTS truncated")
    return lines


def case_ours_lines(row, payments):
    lines = [
        f"BILL_CASE_OURS status={label(row.get('status'), LOWER_LABEL)} "
        f"cashfree_status_here={label(row.get('cashfree_here'), UPPER_LABEL)} method={label(row.get('method'), LOWER_LABEL)} "
        f"next_charge_at={db_minute(row.get('next_charge_at'))} paid_through_at={db_minute(row.get('paid_through_at'))} "
        f"access_status={label(row.get('access_status'), LOWER_LABEL)} access_ends_at={db_minute(row.get('access_ends_at'))}"
    ]
    lines += [
        f"BILL_CASE_OUR_PAYMENT {label(p.get('kind'), UPPER_LABEL)} {label(p.get('status'), LOWER_LABEL)} "
        f"rupees={rupees_from_paise(p.get('paise'))} scheduled={db_minute(p.get('scheduled'))} "
        f"paid={db_minute(p.get('paid'))} recorded={db_minute(p.get('recorded'))}"
        for p in payments[:MAX_CASE_PAYMENTS]
    ] or ["BILL_CASE_OUR_PAYMENT none"]
    return lines


def report(answers, keys, get=cashfree_get):
    """Every line of the report; raises ValueError on anything but labels, dates and counts."""
    unpaid, case, case_payments = (answers[name] for name in STATEMENT_NAMES)
    lines = ["BILLING_UNPAID_REPORT read-only, labels, dates and counts only (no ids, names, emails or Cashfree ids)",
             f"BILL_CASHFREE_KEYS {('environment=' + keys['environment']) if keys else 'unavailable'}"]

    schedules, reads = [], 0
    for row in unpaid:
        if keys and row.get("env") == keys["environment"] and reads < MAX_CASHFREE_READS:
            reads += 1
            status, body = get(keys, row.get("ref"))
            if status == 200 and isinstance(body, dict):
                schedules.append((True, ist_date(subscription_fields(body)["next_schedule_date"])))
                continue
        schedules.append((False, None))
    lines += unpaid_lines(unpaid, schedules)
    if reads >= MAX_CASHFREE_READS and len(unpaid) > MAX_CASHFREE_READS:
        lines.append(f"BILL_UNPAID_CASHFREE truncated read_limit={MAX_CASHFREE_READS}")

    lines.append(f"BILL_CASE selector=organization_pro_year_plain_purchase_approved_2026_12_01_ist matches={len(case)}")
    if len(case) == 1:
        row = case[0]
        subscription = payments = None
        if keys and row.get("env") == keys["environment"]:
            status, body = get(keys, row.get("ref"))
            subscription = body if status == 200 and isinstance(body, dict) else None
            status, body = get(keys, row.get("ref"), "/payments")
            payments = payments_list(body) if status == 200 else None
        lines += case_cashfree_lines(subscription, payments)
        # One checkout matched, so every payment row joined through the same selector is its own.
        lines += case_ours_lines(row, case_payments)
    lines.append("BILLING_UNPAID_REPORT_COMPLETE=true")
    return lines


def main():
    sql = statements()
    rows = sql_rows([f"select count(*)::int as n from public.sea_n_shore_applied_migrations "
                     f"where name = '{REQUIRED_MIGRATION}'", *(sql[name] for name in STATEMENT_NAMES)])
    if rows is None:
        print("BILLING_UNPAID_REPORT=FAIL stage=query")
        return 1
    if rows[0] != [{"n": 1}]:
        print("BILLING_UNPAID_REPORT=FAIL stage=migration")
        return 1
    keys = cashfree_keys()
    try:
        lines = report(dict(zip(STATEMENT_NAMES, rows[1:])), keys)
    except (ValueError, TypeError, AttributeError, KeyError):
        print("BILLING_UNPAID_REPORT=FAIL stage=content")
        return 1
    print("\n".join(lines))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:  # noqa: BLE001 - the public log gets the stage only
        print("BILLING_UNPAID_REPORT=FAIL stage=unexpected")
        sys.exit(1)
