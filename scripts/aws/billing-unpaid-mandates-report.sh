#!/usr/bin/env bash
# Owner (31 Dec): the read-only report on plain purchases approved but never charged (no trial, no coupon, no plan
# starting later, Cashfree charging by itself, no successful charge), grouped by plan, interval, payment method and
# environment, plus one case in detail: one Organization Pro yearly plain purchase approved on 1 Dec 2026. Runs on the
# bootstrap host through SSM; the logic is in billing-unpaid-mandates-report-remote.py.
#
#   plan              checks only (exact commit, account); reads nothing   -> BILLING_UNPAID_REPORT_PLAN_ONLY_NO_REPORT
#   report-once <sha> read-only SQL in one READ ONLY transaction, rolled back, and Cashfree GETs only; writes nothing
#                                                      -> BILL_* lines + BILLING_UNPAID_REPORT_COMPLETE=true
#
# The repository and its Actions logs are public: stdout carries labels, dates and counts only (never an id, a name, an
# email, a phone number, a key or a Cashfree id), and stderr never reaches the log.
set -euo pipefail
umask 077
export AWS_PAGER=""

EXPECTED_ACCOUNT="310356785722"
export AWS_REGION="${AWS_REGION:-ap-south-1}"
ACTION_FILE="scripts/aws/billing-unpaid-mandates-report-action.txt"

[[ "${BILLING_UNPAID_REPORT_EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || {
  echo "BILLING_UNPAID_REPORT_EXPECTED_SHA must be an exact commit SHA." >&2
  exit 1
}
[[ "$(git rev-parse HEAD)" == "$BILLING_UNPAID_REPORT_EXPECTED_SHA" ]]
[[ "$(git remote get-url origin)" == "https://github.com/adityaps70/SEA-N-SHORE-CODEX.git" ]]
git diff --quiet HEAD -- \
  scripts/aws/billing-unpaid-mandates-report.sh \
  scripts/aws/billing-unpaid-mandates-report-remote.py \
  scripts/aws/billing-unpaid-mandates-report-action.txt \
  .github/workflows/aws-billing-unpaid-mandates-report.yml
[[ "$(aws sts get-caller-identity --query Account --output text)" == "$EXPECTED_ACCOUNT" ]]

# The workflow's arm-commit guard already proved that an armed value names the commit it arms and that this run is
# exactly that commit plus the guard file, merged by the owner.
ACTION="$(cut -d' ' -f1 < "$ACTION_FILE" | tr -d '[:space:]')"
case "$ACTION" in
  plan)
    echo "BILLING_UNPAID_REPORT_PLAN_ONLY_NO_REPORT"
    exit 0
    ;;
  report-once)
    # The branch must not have moved since the arm was merged.
    [[ "$(bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1 | cut -f1)" == "$BILLING_UNPAID_REPORT_EXPECTED_SHA" ]] || {
      echo "feat/aws-native-phase-0-1 moved after the arm; refusing." >&2
      exit 1
    }
    ;;
  *) echo "Unsupported billing unpaid mandates report action." >&2; exit 1 ;;
esac

# Anything the script writes to stderr could reach the public log; it reports through stdout lines only.
python3 -I scripts/aws/billing-unpaid-mandates-report-remote.py 2>/dev/null
