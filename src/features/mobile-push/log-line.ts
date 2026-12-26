/**
 * One log line per push event (owner, 25 Dec 2026). awslogs stores every printed line as its own event, and
 * console.info(label, object) prints a long object over several lines, so only "[label] {" would match a log filter
 * and the counts and Expo's error would be lost. The label plus the value as JSON is always one line (JSON escapes any
 * line break inside a string). The worker diagnostic (scripts/aws/mobile-push-worker-lines.jq) reads these lines.
 * Values are counts and Expo's error code and message only: never names, tokens or text.
 */
export type MobilePushLogLabel =
  | '[mobile_push_sweep]'
  | '[mobile_push_sweep_error]'
  | '[mobile_push_receipts]'
  | '[mobile_push_receipts_error]'

export function mobilePushLogLine(label: MobilePushLogLabel, value: unknown): string {
  return `${label} ${JSON.stringify(value ?? null)}`
}
