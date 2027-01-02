# Founding Member, billing, payment, tax and database error labels in the current deployment (owner, 2 Jan 2027).
# One row per label and error class name: count, label, class (or -), first and last UTC time. Labels and class
# names only: never the message text, IDs, names or emails (the repository is public).
def label_re: "founding_member_[a-z_]+|founding_badge_[a-z_]+|billing_[a-z_]+|cashfree_[a-z_]*webhook_failed|payment_[a-z_]+_failed|payment_history_unavailable|payments_[a-z_]+|tax_[a-z_]+_failed|database_query_failed";
[ .events[]
  | (.message | [match(label_re)] | first | .string) as $label
  | select($label != null)
  | { label: $label,
      class: ((.message | [match("name[\"']?:\\s*[\"']([A-Za-z]{1,60}Error)[\"']")] | first | .captures[0].string) // "-"),
      ts: ((.timestamp / 1000) | floor) } ]
| group_by([.label, .class])[]
| [(length | tostring), .[0].label, .[0].class, (map(.ts) | min | todate), (map(.ts) | max | todate)]
| @tsv
