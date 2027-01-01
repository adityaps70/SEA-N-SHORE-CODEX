# The outbox worker's app push lines (owner, 25 Dec 2026), one event per line: "[label] <JSON>"
# (src/features/mobile-push/log-line.ts). Prints the counts the diagnostic reports.
# Errors: a sweep or receipts error line, a sweep that carries Expo's refusal ("error"), and a receipts check that
# counted receipt errors by Expo's code ("errors", e.g. InvalidCredentials: a bad Firebase or Apple key, seen only in
# the receipts, 15 minutes or more after a send).
def push_label: (capture("\\[(?<l>mobile_push_(sweep|sweep_error|receipts|receipts_error))\\]") | .l) // null;
def push_body: (capture("\\[mobile_push_[a-z_]+\\] (?<j>.*)$") | .j | try fromjson catch null) // null;
[.events[] | .message | gsub("[\\r\\n]+$"; "") | {label: push_label, body: push_body}] as $lines
| [$lines[] | select(.label != null)] as $push
| ($push | map(select(.label == "mobile_push_sweep" and (.body | type) == "object" and .body.enabled == true)) | length) as $enabled
| ($push | map(select(.label == "mobile_push_sweep_error" or .label == "mobile_push_receipts_error")) | length) as $errorLines
| ($push | map(select(.label == "mobile_push_sweep" and (.body | type) == "object" and (.body.error // null) != null)) | length) as $refused
| ($push | map(select(.label == "mobile_push_receipts" and (.body | type) == "object" and ((.body.errors // {}) | length) > 0)) | length) as $receiptErrors
| "PUSH_LINES=\($push | length)",
  "PUSH_ENABLED_LINES=\($enabled)",
  "PUSH_REFUSED_SEND_LINES=\($refused)",
  "PUSH_RECEIPT_ERROR_LINES=\($receiptErrors)",
  "PUSH_ERROR_LINES=\($errorLines + $refused + $receiptErrors)"
