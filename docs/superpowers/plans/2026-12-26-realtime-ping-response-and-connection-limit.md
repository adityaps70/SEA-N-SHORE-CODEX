# Live connection: ping response and connection limit (plan, 26 Dec 2026)


**Approved 26 Dec 2026, with ping times written at most every 2 minutes.** App facts (PR 75): it pings every 60 s once
the server answers pings (every 5 min until then); its socket is open only in the foreground; it treats only
`{"pong":true}` as a ping answer and ignores any message it doesn't know. Built as described below; the exact bodies a
client can receive are in `src/features/realtime/realtime-replies.fixture.ts`, and tests pin both that the Lambda sends
exactly those and that a website tab ignores every one of them.

As built: a ping is remembered per Lambda instance for 2 minutes; otherwise one cheap read decides whether to write.
At $connect, rows are read one by one only when the unexpired ones already reach 10, so the usual connect costs
nothing extra. A failed ping record is logged by error name only and the pong is still sent.

Owner's request, from the mobile session. Deadline: 30 Dec, otherwise after 1 Jan. This PR holds only the plan
until the owner approves; the code goes into this same PR afterwards.

## 1. The ping gets an answer

- **Today:** the `$default` route in `infra/aws/app/realtime.tf` has no route response. The Lambda's
  `{"pong":true}` reply to a ping is dropped, so an app can't tell a dead socket from a quiet one.
- **Change:** set `route_response_selection_expression = "$default"` on `aws_apigatewayv2_route.realtime_default`,
  and add an `aws_apigatewayv2_route_response` with `route_response_key = "$default"`. The stage has
  `auto_deploy = true`, so the change goes live without a reconnect. Open sockets keep working.
- **What clients receive:** every client message on `$default` now gets the Lambda's body back:
  - a ping gets `{"pong":true}`;
  - typing gets `{"accepted":true}`, or an error body (`typing_rate_limited`, `typing_not_allowed`, ...).
- **Website tabs:** `parseRealtimeSignal` returns `null` for anything that isn't a known event envelope, and
  `onmessage` drops it (`src/features/realtime/connection.ts:216-221`, `client.ts:228-245`). A test pins that a
  pong and every typing reply are ignored, never shown and never break the socket.
- **App:** app PR 75 must also ignore typing replies (any message without an `eventType` envelope).

## 2. Connection limit: 10, and dead connections don't count

- **Today:** `MAX_CONNECTIONS_PER_MEMBER = 5`. `$connect` counts every row whose `expires_at` (the ticket's end,
  up to an hour) hasn't passed. A connection that died without `$disconnect` keeps counting for up to an hour,
  and the 6th connection is refused.
- **Change, in `infra/aws/app/lambda/realtime-connection.mjs`:**
  - `MAX_CONNECTIONS_PER_MEMBER = 10`.
  - **Each ping records `last_ping_at`:** one `UpdateItem` on the connection row, conditional on the row
    existing. The attribute is not projected into `profile_id-index`, so it costs no index write and needs no
    index change.
  - **`$connect` counts a connection only while it is live:** it hasn't expired, and its newest sign of life
    (`last_ping_at`, or `connected_at` if it never pinged) is under **16 minutes** old.
    - The website pings every 5 minutes, so this allows at least two missed pings plus a 1-minute margin:
      5 + 5 + 5 + 1.
    - `$connect` reads the few rows the index returns with `GetItem` (already allowed). No IAM change.
  - **Nothing is closed to make room.** A connection that no longer counts keeps its row until it expires (TTL)
    or a push finds it gone (`GoneException` removes it). An idle tab that comes back still gets its messages.
- **Unchanged:**
  - The fan-out Lambda: live messages, read receipts and notifications go to every row exactly as today.
  - Typing: the same token check and 2-second limit.
  - Tickets, the authorizer and the 55-minute renewal.
  - The website's 5-minute heartbeat.
- **Old rows:** rows from before the change have no `last_ping_at` and fall back to `connected_at`. A connection
  older than 16 minutes from before the deploy stops counting until its next ping, which only makes room.

## Cost

Mumbai on-demand DynamoDB is **$0.71 per million writes** (AWS price list for ap-south-1, effective 1 Nov 2026).
A ping record is one write.

| Open around the clock | Pings per connection per month | Recording cost |
|---|---|---|
| Today (an upper bound of 20 website connections, 5-minute pings) | 8,640 | about **$0.12 / month** |
| 1,000 members, one website tab each (5-minute pings) | 8,640 | about **$6 / month** |
| 1,000 members, one phone each, if the app pings every 60 s | 43,200 | about **$31 / month** |
| 1,000 members, one phone each, if the app pings every 30 s | 86,400 | about **$61 / month** |

- **Proposal to keep it near nothing:** the Lambda records a ping only when the last recorded one is more than
  2 minutes old.
  - It checks first with an eventually consistent read, which costs 1/10 of a write. Each warm Lambda also
    remembers its recent writes, so it usually skips even the read.
  - A 30-second app ping then costs about $0.02 per phone-month, about **$21 / month at 1,000 phones**, at most.
  - 16 minutes still allows two missed website pings.
- **The app's own pings (app PR 75) cost more than recording them**, whatever this PR does. Each ping is an API
  Gateway message (about $1.00 per million, US East list price; the Mumbai figure isn't confirmed) plus a Lambda
  call ($0.20 per million plus a few milliseconds).
  - At 1,000 phones pinging every 30 s around the clock, that is about $86 + $17 a month.
  - Pinging only while the app is open, and every 60–120 s, cuts this by more than 90%.
- **Today's use costs well under $1 a month for either part.**

## Rollout

1. Code in this PR:
   - the route response in `realtime.tf`;
   - the Lambda changes;
   - `scripts/aws/check-realtime-fanout-plan.py` allowing exactly the new route response and the in-place Lambda
     and route updates;
   - tests: Lambda unit tests (limit 10; stale rows not counted and not deleted; a ping records at most every
     2 minutes; a pong is returned) and website tests (pong and typing replies ignored).
   - Full checks, then CI green, then merge.
2. The realtime infra workflow plans on merge. Its plan must show only:
   - 1 route response created;
   - the `$default` route updated in place;
   - the connection Lambda's code updated in place.
3. An infra arm on `realtime-fanout-infra-action.txt`: Claude opens it, adityaps70 merges it and approves.
4. After apply:
   - the realtime e2e check: live message, typing, read receipt;
   - website smoke;
   - a ping over a test socket gets `{"pong":true}`.
   - Then the guard goes back to `plan`, with a status row.
5. No app deploy is needed; the website code doesn't change.

No migration, and no trial, price, plan or payment changes.
