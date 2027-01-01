#!/usr/bin/env bash
# Owner decision (31 Dec), for one Organization Pro yearly plain purchase approved on 1 Dec 2026: first year free,
# access through 1 December 2027; no payment link or invoice; the mandate is not cancelled. Runs on the bootstrap host
# through SSM; the logic is in billing-first-year-free-fix-remote.py (it loads billing-unpaid-mandates-report-remote.py
# for the same case selector and the Cashfree GETs).
#
#   plan            checks only (exact commit, account) and prints what fix-once would change; reads nothing
#                                                      -> FIRST_YEAR_FREE_* lines + BILLING_FIRST_YEAR_FREE_FIX_PLAN_ONLY_NO_CHANGE
#   fix-once <sha>  one database transaction: refuses unless exactly one checkout matches in exactly the expected state
#                   (Cashfree read with GET only), sets paid through 1 Dec 2027 and the access end, writes two audit
#                   rows, commits, then checks the rows and the mandate at Cashfree     -> ... + FIX_VERIFIED
#
# Never a Cashfree write, never an order, invoice, payment, credit note or earning. The repository and its Actions logs
# are public: stdout carries labels, dates and counts only, and stderr never reaches the log.
set -euo pipefail
umask 077
export AWS_PAGER=""

EXPECTED_ACCOUNT="310356785722"
export AWS_REGION="${AWS_REGION:-ap-south-1}"
ACTION_FILE="scripts/aws/billing-first-year-free-fix-action.txt"

[[ "${BILLING_FIRST_YEAR_FREE_FIX_EXPECTED_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || {
  echo "BILLING_FIRST_YEAR_FREE_FIX_EXPECTED_SHA must be an exact commit SHA." >&2
  exit 1
}
[[ "$(git rev-parse HEAD)" == "$BILLING_FIRST_YEAR_FREE_FIX_EXPECTED_SHA" ]]
[[ "$(git remote get-url origin)" == "https://github.com/adityaps70/SEA-N-SHORE-CODEX.git" ]]
git diff --quiet HEAD -- \
  scripts/aws/billing-first-year-free-fix.sh \
  scripts/aws/billing-first-year-free-fix-remote.py \
  scripts/aws/billing-unpaid-mandates-report-remote.py \
  scripts/aws/billing-first-year-free-fix-action.txt \
  .github/workflows/aws-billing-first-year-free-fix.yml
[[ "$(aws sts get-caller-identity --query Account --output text)" == "$EXPECTED_ACCOUNT" ]]

# The workflow's arm-commit guard already proved that an armed value names the commit it arms and that this run is
# exactly that commit plus the guard file, merged by the owner.
ACTION="$(cut -d' ' -f1 < "$ACTION_FILE" | tr -d '[:space:]')"
case "$ACTION" in
  plan)
    # Reads nothing: no database, no Cashfree, no secret.
    python3 -I scripts/aws/billing-first-year-free-fix-remote.py --plan 2>/dev/null
    exit 0
    ;;
  fix-once)
    # The branch must not have moved since the arm was merged.
    [[ "$(bash scripts/aws/branch-head.sh refs/heads/feat/aws-native-phase-0-1 | cut -f1)" == "$BILLING_FIRST_YEAR_FREE_FIX_EXPECTED_SHA" ]] || {
      echo "feat/aws-native-phase-0-1 moved after the arm; refusing." >&2
      exit 1
    }
    ;;
  *) echo "Unsupported first-year-free fix action." >&2; exit 1 ;;
esac

# Anything the script writes to stderr could reach the public log; it reports through stdout lines only.
python3 -I scripts/aws/billing-first-year-free-fix-remote.py fix-once 2>/dev/null
