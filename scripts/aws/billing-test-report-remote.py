#!/usr/bin/env python3
"""Owner (2 Dec): the read-only check after the supervised LIVE Cashfree test, from the database and counts only.

Runs on the bootstrap host through SSM (scripts/aws/billing-test-report.sh, report-once only). For every auto-pay setup
(public.subscription_checkouts) created inside the committed window (scripts/aws/billing-test-report-window.txt,
"billing <start> <end>") it shows that the setup is closed here and at Cashfree, that no future charge is scheduled for
it, and every payment of those setups by type, status and amount (the refund list). One more line counts the setups of
all members that still have a future charge scheduled.

All statements run through the RDS Data API in ONE transaction: SET TRANSACTION READ ONLY, SET LOCAL statement_timeout,
the statements, then a rollback. Nothing is written anywhere. The repository and its Actions logs are public, so every
line printed carries labels and counts only: never an id, a name, an email, a phone number or a Cashfree id. Every
label is checked against a fixed pattern before it is printed, and anything else prints as "other".

Round 2 (6 Dec): it also reads the outbox worker's billing log lines from the window start until now (CloudWatch Logs,
filter-log-events, read-only) and prints, grouped and counted, the billing / Cashfree event names and the Cashfree error
fields of each refused request (HTTP status, code, type, and the message with anything id-like masked). Ids, emails and
any other field are never printed. If the logs cannot be read, the report says so and goes on.

Owner (7 Dec): one more line type, not limited to the window, answers when Cashfree takes the first real payment of a
mandate charged straight away (a periodic plan with no trial, no plan starting later and no coupon): for every such
mandate ever approved, the method, the amount of the approval check Cashfree took, and the whole hours from approval
(activated_at) to the first successful payment, grouped and counted.

Owner (9 Dec): that line covers only mandates Cashfree charges by itself (mode=auto), so it never describes a Round 2
mandate, whose charges the app raises (mode=merchant). Each BILL_SETUP line now carries the mandate's charge mode and the
payment method stored for it (upi, card, enach, pnach or none), so the method of the mandate under test is in the report.
"""
import datetime as dt
import decimal
import json
import re
import subprocess
import sys

REGION = "ap-south-1"
CLUSTER_ID = "sea-n-shore-staging-aurora"
DATABASE = "sea_n_shore"
WINDOW_PATH = "scripts/aws/billing-test-report-window.txt"
REQUIRED_MIGRATION = "0115_plan_coupon_discounts"
MAX_WINDOW = dt.timedelta(days=7)
MINUTE = r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:00Z"
# Statuses that mean the setup is closed at Cashfree.
CLOSED_AT_CASHFREE = ["CANCELLED", "CUSTOMER_CANCELLED", "COMPLETED", "EXPIRED", "LINK_EXPIRED", "CARD_EXPIRED"]
# Statuses that mean the setup is still open here (the app's own open list, subscription_checkouts_open_idx).
OPEN_HERE = ["created", "pending_approval", "active", "on_hold", "paused"]
STATEMENT_NAMES = ["setups", "state", "payments", "charges", "all_scheduled", "first_charge"]

OUTBOX_LOG_GROUP = "/ecs/sea-n-shore-staging/outbox-worker"
# The worker's billing lines: the sweep summary, the billing service's events and the Cashfree client's events.
LOG_FILTER = "?billing_ ?cashfree_ ?payment_provider_issue ?chargesRaised ?chargeNotices ?configured"
MAX_LOG_EVENTS = 20000
EVENT_NAME = re.compile(r"^\[?((?:billing|cashfree)_[a-z_]{1,60})\]?(?:\s|$)")
# Continuation lines of a multi-line console object: only these keys are read, and only their values are printed.
LOG_FIELD = re.compile(r"^\s+(chargesRaised|chargeNotices|configured|httpStatus|cashfreeCode|cashfreeType|error|reason|"
                       r"endpoint): '?([^']*?)'?,?$")
ISSUE_TAG = "[payment_provider_issue] "

LOWER_LABEL = re.compile(r"^[a-z][a-z_]{0,39}$")
UPPER_LABEL = re.compile(r"^[A-Za-z][A-Za-z_]{0,39}$")
ENVIRONMENTS = {"sandbox", "production"}


def parse_window(text):
    """(start, end) from "billing <start> <end>" in whole UTC minutes, end after start, at most 7 days; else None."""
    match = re.fullmatch(rf"billing ({MINUTE}) ({MINUTE})\n?", text)
    if not match:
        return None
    try:
        start, end = (dt.datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ") for value in match.groups())
    except ValueError:
        return None
    if not start < end <= start + MAX_WINDOW:
        return None
    return match.group(1), match.group(2)


def read_window():
    with open(WINDOW_PATH, encoding="utf-8") as handle:
        return parse_window(handle.read())


def statements(start, end):
    """The five read-only statements. start and end are already proven to be whole UTC minutes (parse_window)."""
    assert re.fullmatch(MINUTE, start) and re.fullmatch(MINUTE, end)
    window = f"c.created_at >= timestamptz '{start}' and c.created_at < timestamptz '{end}'"
    closed = ", ".join(f"'{status}'" for status in CLOSED_AT_CASHFREE)
    open_here = ", ".join(f"'{status}'" for status in OPEN_HERE)
    return {
        "setups": (
            "select c.provider_environment as env, c.plan_code as plan, c.billing_interval as every, "
            "(c.coupon_free_until is not null) as coupon, coalesce(c.charge_mode, 'auto') as mode, "
            "coalesce(c.payment_method, 'none') as method, c.status, coalesce(c.provider_status, 'none') as cashfree, "
            "count(*)::int as n from public.subscription_checkouts c "
            f"where {window} group by 1, 2, 3, 4, 5, 6, 7, 8 order by 1, 2, 3, 4, 5, 6, 7, 8"
        ),
        "state": (
            f"select count(*) filter (where coalesce(c.provider_status, 'none') not in ({closed}))::int "
            "as not_closed_at_cashfree, "
            f"count(*) filter (where c.status in ({open_here}))::int as open_here, "
            "count(*) filter (where c.status in ('active', 'on_hold') and c.next_charge_at > now())::int "
            "as future_charge "
            f"from public.subscription_checkouts c where {window}"
        ),
        "payments": (
            "select p.payment_type as kind, p.status, p.amount_minor as paise, count(*)::int as n "
            "from public.subscription_payments p join public.subscription_checkouts c on c.id = p.checkout_id "
            f"where {window} group by 1, 2, 3 order by 1, 2, 3"
        ),
        # Plan coupons Part B (owner, 3 Dec): each charge the app raised on a 'merchant' mandate, with the minute (UTC)
        # it is scheduled to be taken and whether its advance-notice email went out. Times and counts only.
        # Round 2 (6 Dec): plus the charge's raw status (RAISING / RAISE_ERROR while the app raises it, then the status
        # Cashfree returned), to tell a charge Cashfree accepted from one it refused.
        "charges": (
            "select charge.status, charge.amount_minor as paise, coalesce(to_char(charge.scheduled_for at time zone 'UTC', "
            "'YYYY-MM-DD\"T\"HH24:MI\"Z\"'), 'none') as scheduled_for, (charge.notice_sent_at is not null) as notice, "
            "coalesce(charge.raw_status, 'none') as raw, "
            "count(*)::int as n from public.subscription_payments charge "
            "join public.subscription_checkouts c on c.id = charge.checkout_id "
            f"where {window} and c.charge_mode = 'merchant' and charge.payment_type = 'CHARGE' "
            "group by 1, 2, 3, 4, 5 order by 3, 1, 2, 4, 5"
        ),
        "all_scheduled": (
            "select c.provider_environment as env, count(*)::int as n from public.subscription_checkouts c "
            "where c.status in ('active', 'on_hold') and c.next_charge_at > now() group by 1 order by 1"
        ),
        # Owner (7 Dec): every approved mandate charged straight away (Cashfree schedules its first charge), any time.
        "first_charge": (
            "select env, method, auth_paise, first_charge_hours, count(*)::int as n from ("
            "select c.provider_environment as env, coalesce(c.payment_method, 'none') as method, "
            "(select max(ap.amount_minor) from public.subscription_payments ap where ap.checkout_id = c.id "
            "and ap.payment_type = 'AUTH' and ap.status = 'success') as auth_paise, "
            "(select floor(extract(epoch from min(coalesce(fc.paid_at, fc.created_at)) - c.activated_at) / 3600)::int "
            "from public.subscription_payments fc where fc.checkout_id = c.id and fc.payment_type = 'CHARGE' "
            "and fc.status = 'success') as first_charge_hours "
            "from public.subscription_checkouts c where coalesce(c.charge_mode, 'auto') = 'auto' and c.starts_at is null "
            "and c.activated_at is not null) mandates group by 1, 2, 3, 4 order by 1, 2, 3, 4"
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


def sql_rows(statement_list):
    """Runs the statements in ONE READ ONLY transaction (30 s per statement), then rolls back. Rows per statement."""
    cluster = ((aws("rds", "describe-db-clusters", "--db-cluster-identifier", CLUSTER_ID) or {}).get("DBClusters")
               or [{}])[0]
    arn, secret = cluster.get("DBClusterArn"), (cluster.get("MasterUserSecret") or {}).get("SecretArn")
    if not arn or not secret:
        return None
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


def label(value, pattern):
    return value if isinstance(value, str) and pattern.match(value) else "other"


def count(value):
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError("not a count")
    return value


def rupees(paise):
    if isinstance(paise, bool) or not isinstance(paise, int):
        raise ValueError("not an amount")
    return f"{decimal.Decimal(paise) / 100:.2f}"


def setup_line(row):
    coupon = row.get("coupon")
    if not isinstance(coupon, bool):
        raise ValueError("not a flag")
    env = row.get("env") if row.get("env") in ENVIRONMENTS else "other"
    return (f"BILL_SETUP {env} {label(row.get('plan'), LOWER_LABEL)} {label(row.get('every'), LOWER_LABEL)} "
            f"coupon={'true' if coupon else 'false'} mode={label(row.get('mode'), LOWER_LABEL)} "
            f"method={label(row.get('method'), LOWER_LABEL)} {label(row.get('status'), LOWER_LABEL)} "
            f"cashfree={label(row.get('cashfree'), UPPER_LABEL)} n={count(row.get('n'))}")


def state_line(row):
    return (f"BILL_STATE not_closed_at_cashfree={count(row.get('not_closed_at_cashfree'))} "
            f"open_here={count(row.get('open_here'))} future_charge={count(row.get('future_charge'))}")


def payment_line(row):
    return (f"BILL_PAYMENT {label(row.get('kind'), UPPER_LABEL)} {label(row.get('status'), LOWER_LABEL)} "
            f"rupees={rupees(row.get('paise'))} n={count(row.get('n'))}")


SCHEDULED_MINUTE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}Z$")


def charge_line(row):
    notice = row.get("notice")
    if not isinstance(notice, bool):
        raise ValueError("not a flag")
    scheduled = row.get("scheduled_for")
    if scheduled != "none" and not (isinstance(scheduled, str) and SCHEDULED_MINUTE.match(scheduled)):
        raise ValueError("not a scheduled minute")
    return (f"BILL_CHARGE {label(row.get('status'), LOWER_LABEL)} rupees={rupees(row.get('paise'))} "
            f"scheduled={scheduled} notice={'sent' if notice else 'not_sent'} "
            f"cashfree={label(row.get('raw'), UPPER_LABEL)} n={count(row.get('n'))}")


EMAIL = re.compile(r"[^\s@]+@[^\s@]+")
ISO_TIME = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ][0-9:.]+(Z|[+-][0-9:]+)?)?[.,;:)]?$")


def masked_text(value, limit=160):
    """Free text from a log or Cashfree (an error message) with anything that could identify someone or something
    masked: emails, and every word with a digit (dates and times aside) or of 24+ characters becomes <x>."""
    if not isinstance(value, str):
        return "none"
    words = []
    for word in EMAIL.sub("<x>", value).split():
        if ISO_TIME.match(word):
            words.append(word)
        elif any(ch.isdigit() for ch in word) or len(word) >= 24:
            words.append("<x>")
        else:
            words.append(word)
    text = re.sub(r"[^A-Za-z0-9 _.,:;'()/<>=-]", "", " ".join(words))
    return text[:limit] or "none"


def log_minute(ms):
    return dt.datetime.fromtimestamp(ms / 1000, tz=dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


def log_lines(events):
    """Grouped, counted lines from the worker's log events (dicts with message and timestamp)."""
    groups = {}

    def add(key, ms):
        first, last, n = groups.get(key, (ms, ms, 0))
        groups[key] = (min(first, ms), max(last, ms), n + 1)

    for event in events:
        message, ms = event.get("message"), event.get("timestamp")
        if not isinstance(message, str) or isinstance(ms, bool) or not isinstance(ms, int):
            continue
        message = message.rstrip("\n")
        if message.startswith(ISSUE_TAG):
            try:
                issue = json.loads(message[len(ISSUE_TAG):])
            except ValueError:
                issue = None
            if isinstance(issue, dict):
                status = issue.get("httpStatus")
                add(("BILL_LOG_CASHFREE", label(issue.get("event"), LOWER_LABEL),
                     f"{label(issue.get('method'), UPPER_LABEL)} {masked_text(issue.get('endpoint'), 40)}",
                     f"http={status if isinstance(status, int) and not isinstance(status, bool) else 'none'}",
                     f"code={label(issue.get('cashfreeCode'), UPPER_LABEL)}",
                     f"type={label(issue.get('cashfreeType'), UPPER_LABEL)}",
                     f'message="{masked_text(issue.get("cashfreeMessage"))}"'), ms)
                continue
        name = EVENT_NAME.match(message)
        if name:
            add(("BILL_LOG_EVENT", name.group(1)), ms)
            continue
        field = LOG_FIELD.match(message)
        if field:
            value = field.group(2)
            # Counts and HTTP statuses print as they are; anything else is masked text.
            shown = value if re.fullmatch(r"[0-9]{1,6}", value) else masked_text(value, 60)
            add(("BILL_LOG_FIELD", f"{field.group(1)}={shown}"), ms)
    lines = []
    for key in sorted(groups):
        first, last, n = groups[key]
        lines.append(f"{' '.join(key)} first={log_minute(first)} last={log_minute(last)} n={n}")
    return lines or ["BILL_LOG none"]


def read_log_events(start, now_ms):
    """The worker's billing log events from the window start until now; None when they cannot be read."""
    start_ms = int(dt.datetime.strptime(start, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc).timestamp() * 1000)
    result = aws("logs", "filter-log-events", "--log-group-name", OUTBOX_LOG_GROUP, "--start-time", start_ms,
                 "--end-time", now_ms, "--filter-pattern", LOG_FILTER, "--max-items", MAX_LOG_EVENTS)
    if result is None or not isinstance(result.get("events"), list):
        return None
    return result["events"]


def scheduled_line(row):
    env = row.get("env") if row.get("env") in ENVIRONMENTS else "other"
    return f"BILL_ALL_SCHEDULED {env} n={count(row.get('n'))}"


def first_charge_line(row):
    env = row.get("env") if row.get("env") in ENVIRONMENTS else "other"
    auth, hours = row.get("auth_paise"), row.get("first_charge_hours")
    if hours is not None and (isinstance(hours, bool) or not isinstance(hours, int)):
        raise ValueError("not whole hours")
    return (f"BILL_FIRST_CHARGE {env} mode=auto method={label(row.get('method'), LOWER_LABEL)} "
            f"auth_rupees={'none' if auth is None else rupees(auth)} "
            f"hours_after_approval={'none' if hours is None else hours} n={count(row.get('n'))}")


def report_lines(start, end, answers):
    """Every line of the report, from the rows of each statement; raises ValueError on anything but counts."""
    setups, state, payments, charges, scheduled, first = (answers[name] for name in STATEMENT_NAMES)
    if len(state) != 1:
        raise ValueError("state is one row")
    lines = ["BILLING_TEST_REPORT read-only, counts only (no ids, names, emails, phones or Cashfree ids)",
             f"BILL_WINDOW {start} {end}"]
    lines += [setup_line(row) for row in setups] or ["BILL_SETUP none"]
    lines.append(state_line(state[0]))
    lines += [payment_line(row) for row in payments] or ["BILL_PAYMENT none"]
    lines += [charge_line(row) for row in charges] or ["BILL_CHARGE none"]
    lines += [scheduled_line(row) for row in scheduled] or ["BILL_ALL_SCHEDULED none"]
    lines += [first_charge_line(row) for row in first] or ["BILL_FIRST_CHARGE none"]
    lines.append("BILLING_TEST_REPORT_COMPLETE=true")
    return lines


def main(argv):
    try:
        window = read_window()
    except OSError:
        window = None
    if not window:
        print("BILLING_TEST_REPORT=FAIL stage=window")
        return 1
    if argv[1:] == ["--check-window"]:
        return 0
    start, end = window
    sql = statements(start, end)
    rows = sql_rows([f"select count(*)::int as n from public.sea_n_shore_applied_migrations "
                     f"where name = '{REQUIRED_MIGRATION}'", *(sql[name] for name in STATEMENT_NAMES)])
    if rows is None:
        print("BILLING_TEST_REPORT=FAIL stage=query")
        return 1
    if rows[0] != [{"n": 1}]:
        print("BILLING_TEST_REPORT=FAIL stage=migration")
        return 1
    try:
        lines = report_lines(start, end, dict(zip(STATEMENT_NAMES, rows[1:])))
    except (ValueError, TypeError, AttributeError):
        print("BILLING_TEST_REPORT=FAIL stage=content")
        return 1
    now_ms = int(dt.datetime.now(dt.timezone.utc).timestamp() * 1000)
    events = read_log_events(start, now_ms)
    if events is None:
        lines.insert(-1, "BILL_LOG unavailable")
    else:
        lines[-1:-1] = log_lines(events)
        if len(events) >= MAX_LOG_EVENTS:
            lines.insert(-1, "BILL_LOG truncated")
    print("\n".join(lines))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except Exception:  # noqa: BLE001 - the public log gets the stage only
        print("BILLING_TEST_REPORT=FAIL stage=unexpected")
        sys.exit(1)
