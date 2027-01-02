# Architecture status

**Goal: cut the AWS bill while handling more users at once.**

Every architecture step updates this file in the same pull request, or the rearm commit that follows its run.
Include it in any handover. The plan was not written down before 8 Dec 2026, so it was rebuilt from the
history of `feat/aws-native-phase-0-1`. Anything the history does not prove is marked **to verify**.

How to read it:
- **Applied live**: the guarded run finished and its guard went back to `plan`.
- **Built, not applied**: merged to feat but not yet run against AWS.
- **Not started**: planned only.
- **Arm**: whether going live needs an arm PR, which the owner merges and approves in `staging-apply`.

Run numbers are GitHub Actions runs, taken from the rearm commits on feat.

Last updated: 24 Dec 2026.

## Summary

| Item | Goal | Status | Arm |
| --- | --- | --- | --- |
| Round DB cost trim (approved 11 Nov) | Smaller AWS bill | Applied live, run 43063495552 | Done (`cost-trim-infra`) |
| Round DB queries (11–12 Nov) | Less database work per page | Applied live (deploys and two migrations, below) | Done |
| Aurora 2 → 4 ACU + hourly extra-capacity check (approved 12 Nov) | More users at once, extra cost watched | Applied live, run 43172373348 | Done (`aurora-capacity-infra`) |
| Round ARCH Phase 1: signed-in load test | Measure how many members at once | Built and used. Last full run stopped at step 2 of 7 (Aurora CPU) | Each run is an arm (`load-test`) |
| Round ARCH broadcast fix → Phase 5 (8–10 Nov) | Realtime pushes only to the people who need them | Applied live (app and infra, below) | Done |
| Round CAP (13–14 Nov) | Fewer requests and database reads per member | Applied live (below) | Done |
| Round P3 capacity and media (25 Oct – 7 Nov) | Page cache, scaling, media costs, capacity report | Applied live (page cache seen working on 9 Dec), run numbers **to verify** | Done; the report runner arms again per report |
| Private-reports lifecycle (17 Nov) | Old private reports expire on their own | Applied live, run 44263156985 | Done (`private-reports-lifecycle`) |
| Lambda Node.js 22 → 24 (January) | Stay on a supported runtime | Not started | Yes, the infra runners that own each Lambda |
| Retire the pinned social worker image (8 Dec) | A rollback or recreate can't run September code | Not started | Yes (see below) |
| Faster signed-out public pages (SEO audit, 9 Dec) | Real mobile visitors get the main content sooner | Steps 1–3 approved 9 Dec, being built; not live | Yes: a deploy, then an edge apply (see below) |
| Mobile app edge (approved 14 Dec, about +$1 a month) | Staff can test the Android app before Christmas | Live 16 Dec: edge (run 49786836329), 0123, and the app deploy (run 49804518938) | Done |
| Pre-Christmas app deploy (17 Dec) | Mobile follow-ups, billing fix, Admin › All posts, how-to videos | Live 17 Dec, run 49982226097 | Done (`staging-deploy`) |
| Mobile interactions deploy (17 Dec) | App likes, comments, video; privacy wording | Live 17 Dec, run 50046658995 | Done (`staging-deploy`) |
| Admin › All posts media deploy (17 Dec) | Posts shown in full for moderators | Live 17 Dec, run 50101622127 | Done (`staging-deploy`) |
| App-route batch (21 Dec, owner's urgent decision) | 19 new app routes before the freeze | Live 21 Dec, run 50792994993 | Done (`staging-deploy`) |
| Deploy 1 (brought forward to 22 Dec; owner cancelled the freeze) | Held PRs, app push tables, Sign in with Apple infra | Live 22 Dec: 0124 (run 51059745789), 0125 (run 51082444696), 0127 (run 51088624809), Apple infra (run 51094206585; `APPLE_SIGN_IN_READY` off), deploy `af512f2c` (run 51109539706) | Done. The one-hop redirect (#761) followed on 23 Dec with its own infra arm |
| Test / tutorial account flag (migration 0125) | Admins hide test accounts from people search, suggestions, other members' feeds and admin totals | Live 22 Dec (0125 run 51082444696, deploy run 51109539706) | Done |
| seaandshore.in in one hop (after deploy 1, owner 22 Dec) | Old domain lands on seanshore.net in one redirect, not two | Live 23 Dec (arm #848, run 51284634838): one change, the redirect function; one hop checked live; guard back to `plan` | Done |
| Batch 1 deploy (23 Dec) | App feed actions (#810–#816) and the Jobs vessel-type fix (#847) | Live 23 Dec: deploy `4736c8ce` (arm #849, run 51292657110); vessel filter returns jobs for 8 of 15 types (was 0); new app routes answer 401 without a token | Done (`staging-deploy`). Batches 2–3 and the firewall change (#825) follow |
| Firewall change for app batches 2 and 8 (#825, 24 Dec) | Bearer JSON POSTs to /api/mobile/v1/profile, /support and /learn/answers skip the managed body XSS block, like messages and posts | Applied 24 Dec (arm #850, run 51579538290): one web ACL update, drift-free after apply, checked from outside. The run then stopped at its mobile-client check, which predates the Apple sign-in setup (ALLOW_CUSTOM_AUTH); that check is fixed separately. Guard back to `plan` | Done |
| App batches 2–3 deploy (24 Dec) | Onboarding and username, privacy, message edit/react/delete, notification filters, blocked & muted, profile connection state (#819, #822, #817, #818, #820, #823) | Live 24 Dec: deploy `64af3f02` (arm #852, run 51588421546); new routes answer 401 without a token (onboarding and privacy were 404); website profile, help and contact unchanged | Done (`staging-deploy`). Batches 4–6 (with #843) and 7–8 follow |
| App batches 4–6 deploy (24 Dec) | Communities, events, saved jobs/applications/alerts, search tabs and recent searches, organisation follow, video and document posts, DG profile upload, @mentions, photo tags, and #843 (community members, suggestion dismiss, network lists, hashtag suggestions) (#821, #824, #826, #827, #828, #830, #832, #833, #835, #843) | Live 24 Dec: deploy `2003ed28` (arm #854, run 51622545124); all 31 new route/method pairs answer 401 without a token (25 were 404 before); website home, jobs, learn, help, events, community and search unchanged; health ok | Done (`staging-deploy`). Batches 7–8 follow |
| App batches 7–8 deploy (25 Dec) | Email notification settings, download my data, support requests and guides, verification status, quizzes and assignments, learning certificates, live sessions, company crew training invitations (#837, #838, #839, #840, #829, #831, #834, #836) | Live 25 Dec: deploy `2f8ed520` (arm #871, run 51740029004); all 27 new route/method pairs answer 401 without a token (all were 404 before); website home, jobs, learn, help, contact and settings unchanged; health ok | Done (`staging-deploy`). Mobile parity parts (#855–#865) follow |
| Mobile parity parts deploy (25 Dec) | App parity parts A–H, C4 organization-post privacy, network privacy note, paid events by format (#855–#865 via #872) | Live 25 Dec: deploy `34309fce` (arm #873, run 51749618100); all 19 new route/method pairs answer 401 without a token; batches 4–8 unchanged; website pages unchanged; health ok | Done (`staging-deploy`). No migration |
| Opportunities deploy, switched off (25 Dec) | Opportunities section code (#866–#870 via #875), site setting `opportunities` off; migrations 0128 and 0129 not yet applied | Live 25 Dec: deploy `5a5bc855` (arm #876, run 51759850395); website pages, menu pages and app messaging routes unchanged; `/opportunities` signs visitors in, then not found while off | Done (`staging-deploy`). Next: 0128/0129 migration arm, owner's OK first |
| Opportunities migrations 0128 and 0129 (25 Dec) | 7 notification types; 7 Opportunities tables with their indexes and rules | Applied 25 Dec (arm #877, run 51764718396): both files applied and verified (notice types 7, tables 7, unique rules 2, app access 7); website pages, menu pages, app messaging routes and earlier app routes unchanged; site setting `opportunities` still off | Done (`opportunities-migration`). Owner switches the setting to admins |
| Opportunities registration choice, last app gaps, showsRole, List your business (26 Dec) | #879, #880, #881 and #883: registration choice (code only; 0131 not yet run), app routes (Add your organization, hide a recommended course, role pickers, memberType, PDF page count, About the trainer), two CV fixes, showsRole, the List your business button | Live 26 Dec (arm #884, run 51852162471, feat a6c7c6a7): website, menu pages, app messaging and earlier app routes unchanged; new dismiss route and taxonomy answer 401 without a token; Opportunities pages send signed-out visitors to sign-in; setting stays admins | Done (`staging-deploy`). Next: 0131 arm |
| Opportunities migration 0131 (26 Dec) | Three registration columns on opportunity_versions (llpin, registration_type, registration_number) with their rules; the completeness rule now needs at least one registration (owner-approved) | Applied 26 Dec (arm #885, run 51856899006): applied and verified (columns 3, column rules 3, completeness rule 1); website, menu pages, app messaging and earlier app routes unchanged; the form now offers all four registrations; setting stays admins | Done (`opportunity-registration-migration`). Next: phone notifications (#882) |
| Phone push Arm A: outbox worker may read the Expo token (26 Dec) | #882 merged (410cfa4f): one inline policy on the outbox worker role, `secretsmanager:GetSecretValue` on `sea-n-shore/expo-push*` (default KMS key, no KMS change) | Applied 26 Dec (arm #886, run 51913491053): applied and verified; one create; after: outbox worker matches, web task absent; pushes still off (no `MOBILE_PUSH_ENABLED` until Arm B) | Done (`expo-push-secret-policy`). Next: worker diagnostic fix #887, then Arm B (staging deploy) |
| Phone push Arm B: staging deploy switches app pushes on (26 Dec) | #882 (web task `MOBILE_PUSH_ENABLED=1`; outbox worker `MOBILE_PUSH_ENABLED=1`, `EXPO_PUSH_SECRET_ID`; only devices registered at or before a notification's time; one-line push logs) and #887 (worker log check reads through SSM) | Live 26 Dec (arm #888, run 51919469133, feat 4c04774f): website and app routes unchanged; `/push/devices` and `/push/preferences` answer 401 without a token (405 for undefined methods), not 404; worker log check (run 51921757208): settings `EXPO_PUSH_SECRET_ID=set,MOBILE_PUSH_ENABLED=1`, enabled line 1, push errors 0 | Done (`staging-deploy`). Next: owner's signed-in check with build 47; receipts check 20+ minutes after the first sends |
| Full-screen and logo fix, FAQ videos, Opportunities access (26 Dec) | #889 (signed-in logo goes to /home; full-screen fix), #890 (how-to video links in the landing page and /help FAQs), #891 (Opportunities: everyone reads, paid yearly Creator Pro members can apply); no migration | Live 26 Dec (arm #892, run 51928281907, feat 63f2a835): website and app routes unchanged (smoke 19 + 27 + 31 routes, only the known 405), Opportunities pages still redirect signed-out visitors to sign-in, `/push/devices` and `/push/preferences` 401; landing FAQ shows "Watch how-to videos" and five "Watch:" links; phone push receipts check (run 51927845916): checked 1, removed 0, errors 0 | Done (`staging-deploy`); opportunities setting stays "admins". Next: #893 (push speed) and #894 (headline follows rank), one deploy arm |
| Phone pushes at chat-app speed; headline follows rank (26 Dec) | #893 (messages after 5 s, every message with at most one per chat every 10 s and the newest replacing the older one via Expo collapseId/tag; activity after 10 s; worker push loop every 5 s; 100 message pushes an hour; log adds skippedReasons and sendDelaySeconds) and #894 (a headline set from the rank follows a changed or removed rank; a written one never changes); no migration | Live 26 Dec (arm #895, run 51935085389, feat 26712408): website and app routes unchanged (smoke 19 + 27 + 31 routes, only the known 405), `/push/devices` and `/push/preferences` 401; worker log check (run 51937382743): settings `EXPO_PUSH_SECRET_ID=set,MOBILE_PUSH_ENABLED=1`, enabled line 1, two sends with sendDelaySeconds 7 and 9, push errors 0 | Done (`staging-deploy`); opportunities setting stays "admins". Next: live-connection ping response and connection limit (cost and plan first) |
| Learn: Incident Investigation (26 Dec) | #896 (Incident Investigation category, a row on Learn shown once it has courses, public page `/learn/incident-investigation`; only that exact path opens signed out); #897 merged in the same commit but its realtime Lambda and route response go live only through the realtime infra arm; no migration | Live 26 Dec (arm #899, run 51945314031, feat 230adb2e): website and app routes unchanged (smoke 19 + 27 + 31 routes, only the known 405), `/push/devices` and `/push/preferences` 401; `/learn/incident-investigation` 200 signed out, `noindex` and not in the sitemap until the first course, deeper paths 307 to sign-in | Done (`staging-deploy`). Next: realtime infra plan, then the realtime infra arm (#897), then the website realtime e2e |
| Live connection: ping answer, ping times, 10 connections (26 Dec) | #897 (the `$default` route has a route response, so a ping gets `{"pong":true}`; the connection Lambda records a ping at most every 2 min, allows 10 connections, and when 10 exist does not count one with no sign of life in 16 min, never closing it); no migration, no IAM change | Applied 26 Dec (arm #900, run 51952187465, feat 4e8ada8c): only the connection Lambda code changed and the route response was added; fan-out code, rule, policy and reservations unchanged; no difference after the apply | Done (`realtime-fanout-infra`). Next: website realtime e2e with typing and the pong (one arm), then the owner tests the app |
| Learn: Incidents as their own section (26 Dec) | Live (deploy run 51966734837, 01fb7624) | #904: Incidents above the courses on small cards, /learn/incidents and /learn/incidents/<slug>; old course, lesson and preview links 308 to the incident page; signed-out video, captions and full article; quiz sign-in only; silent enrolment; Learn counts 8 courses; two app routes (Bearer). No migration. Checked live signed out; guard back to plan. |
| Learn: incident pages members only, interim (26 Dec, night) | Live (deploy run 51988790204, 62aa4261 arming a9509bd0) | #908: /learn/incidents/<slug> signed out goes to sign-in and back (next=); the list stays public; incident captions 404 signed out (Free preview too), any signed-in member reads them; "Incident Investigation" title; incident pages out of the sitemap. #907: incident minutes rounded to the nearest minute. No migration. Checked live signed out (no-store, no cached open page); smoke as expected; guard back to plan. Full version #909 follows. |
| Learn: Incident Investigation, members only, full version (27 Dec) | Live (deploy run 52057637184, f6be81c8 arming 3c9425ef) | #909: signed out the incident page is a public teaser (cover, title, type, intro, key facts, Share, sign-up box with return path), no video, captions, article or quiz sent; per-visitor no-store caching; JSON-LD Article with isAccessibleForFree false; captions 404 signed out (Free preview ignored for incidents), members by session, the app by a signed 2-hour address (existing realtime ticket secret); "Incident Investigation" everywhere; incident pages back in the sitemap. No migration. Checked live signed out 28 Dec (rearm was late: the deploy finished 27 Dec 04:58 UTC and the guard stayed armed until this commit); smoke as expected; guard back to plan. |
| Realtime live check after Incident Investigation (28 Dec) | Passed (run 52240508798, 211d2a48 arming 1d081d5d) | Realtime end-to-end check against the live site after the #909 deploy: guard and realtime-e2e jobs green; the connect probe, diagnostic and cleanup jobs were not needed. No AWS change. Guard back to plan. |
| Course promo codes: free 100% codes, migration 0132 (28 Dec) | Applied (run 52252994184, 7a115d11 arming 890c2d69) | #913 migration 0132 on learning_promo_redemptions: is_free (default false) and enrollment_id (reference only, cleared when the enrolment is deleted), rule that a use has its order unless it is free, order_id optional, partial index on enrollment_id. Orders table unchanged. Runner verified the column, is_free, rule, order_id optional and index. The app code for free codes is not live until the deploy arm; the live app keeps working (it always sets order_id). Guard back to plan. |
| Course promo codes: free 100% codes and edit limits live (28 Dec) | Live (deploy run 52256677252, 443bac3f arming 637aa659) | #913: a code covering the whole price enrols the member free ("Enrol free with this code": no Cashfree, no order, invoice, earning or GST; one use counted; dates and limits kept); codes below 100% keep the ₹1 / $1 minimum; an open checkout is cancelled (Cashfree terminate, not blocking) and a late payment is marked for refund; 5 wrong codes per member per hour; double press gives one enrolment; removed access refused; trainers edit total uses and end date, with a warning on 100% codes lacking either. Migration 0132 applied first (run 52252994184). Checked live signed out: promo studio redirects to sign-in, 8 course pages 200, incident checks unchanged, mobile routes 401; smoke as expected. Guard back to plan. |
| First January deploy (1 Jan 2027) | Live (deploy run 53151039672, 3a6b44da arming ea09f184) | #942 first charge date and keep-old mandate rules, #921 job closed status, #874, #878 search test, #948 footer Facebook link (facebook.com/seanshore.in), plus #946 Admin › Billing "Needs attention", #947, #916 already on feat. Before it: billing report run 53129801022 (read-only), first-year-free data fix run 53136096452 (FIX_VERIFIED, cashfree_writes=0), January migration 0130/0133/0134/0135 run 53146335087 (APPLY_VERIFIED). Full suite on the deployed tree 10,762 passed. Web and both workers on the new image, rollout COMPLETED. Checked live signed out: home, pricing, jobs, learn, help, sign-in, 5 course and 5 job pages 200; admin, billing, opportunities and search redirect to sign-in; mobile routes 401; health 200. Guard back to plan. |
| Founding Member release (2 Jan 2027) | Live, switch off (migration 0118 run 53266376954 APPLY_VERIFIED; deploy run 53288621555, 00586204 arming c0bf8f49) | Founding Member lifetime plan (#898 via #950, #917, #918, #919) and Admin › Billing trial wording (#955). The plan stays off until the owner switches it on in Admin. Guards back to plan. |

## Round DB

### Cost trim (owner-approved 11 Nov)
- **What:**
  - Container Insights off;
  - alarms;
  - ECR keeps 10 + 10 images;
  - 14-day log retention for the welcome Lambda;
  - AWS Infrastructure CI runs on pull requests.
- **Built:** commit `96208643`. Runner `scripts/aws/cost-trim-infra.sh`, guard `scripts/aws/cost-trim-infra-action.txt`.
- **Applied live:** arm `ad50385f`, run 43063495552, back to `plan` in `613a0111`.
- **Saving in rupees:** **to verify** against the AWS bill.

### Fewer queries per page (11–12 Nov)
- **Deploy A** (`a0b249d4`): fewer queries per signed-in page. Deploy run 43036267467.
- **Indexes migration:** the claims `lower(email)` index, built concurrently. Run 43046153298.
- **Deploy B** (`4ee2c116`): final-reminder summary rewrite. Deploy run 43048243159.
- **App role time limits** (`a2f75e49`): statements stop at 10 s, an idle transaction at 60 s. Migration run 43076690870.
- **Deploy C** (`52304d44` and others): newest-comments preview, and relationship reads that touch only the rows between the viewer and those members. Deploy run 43085332832.
- **People you may know fixes 1 and 2** (`c3a78687`, owner-approved 12 Nov). Deploy run 43190997813.
- **Option A** (`345767e4`): feed candidates and "People similar to", with the same results for a fraction of the work. Deploy run 43257625224.

### Aurora capacity 2 → 4 ACU, with the hourly extra-capacity check (owner-approved 12 Nov)
- **What:**
  - the Aurora Serverless v2 maximum goes from 2 to 4 ACU (`infra/aws/app/aws-native-variables.tf`, `aurora_max_acu`);
  - capacity above 2 ACU is paid per use;
  - an hourly check (`infra/aws/app/aurora-capacity.tf`) emails at about ₹700 a month of extra capacity.
- **Built:** commit `5517294e`. Runner `scripts/aws/aurora-capacity-infra.sh`.
- **Applied live:** arm `4f1ca9d1`, run 43172373348, back to `plan` in `a1bc0879`.
- **To verify:**
  - that the live maximum is still 4 ACU;
  - whether the extra-capacity email has ever fired.

## Round ARCH

### Phase 1: signed-in load test
- **What:** the load test signs in as test accounts, which it creates before each run and deletes after (`a23b95b4`).
  - It reached 1,000 accounts on 16 runners in `dcd5a53e`.
  - Cognito sends no email or SMS to test accounts.
- **Runs:**
  - 11 Nov daytime: run 43004926175.
  - 12 Nov re-test at 4 ACU: run 43208529584.
  - 18 Nov smoke, 10 members: run 44328902760. Traffic was fine, but the sign-out clean-up task failed.
  - 18 Nov daytime, 25 → 1,000 members in 7 steps: run 44352035832.
    - It **stopped in step 2 on Aurora CPU**.
    - The test accounts were deleted, with 0 left.
    - The database report for that window was run 44372594496.
- **Open:**
  - The goal of handling more users at once is **not yet met** at the step-2 level.
  - Work after 18 Nov aimed at that limit, and when the next load test runs, are **to verify**.

### Broadcast fix (8 Nov) and Phases 2–5
- **Broadcast fix:**
  - Feed hints go only to the author's network or the post's author, never to every connection (`1201db39`).
  - The realtime fan-out Lambda got its own guarded runner (`1df591c5`).
  - App deploy run 42462330307; fan-out infra run 42464168378.
- **Phase 2:**
  - Public pages for claimed organizations, cached at CloudFront (`6b762246`). Deploy run 42837783799.
  - The infra part (`64d4f81c`) lets the web task clear those pages from the cache. Its apply run is **to verify**.
- **Phases 3 and 4:** not found under those names in the history. **To verify.**
- **Phase 5:**
  - Socket heartbeat, at most 5 connections, a spread-out reconnect, and feeds that poll only while the socket is down (`b79d3098`).
  - Unread counts are pushed, so the bell polls only while the socket is down.
  - Reserved Lambda concurrency.
  - Migration 0098 can be reverted with a guarded `revert-once`.
  - App deploy run 42620196697; realtime infra run 42643134252; before-and-after report run 42772659254.

## Round CAP (13–14 Nov)
- **Step 1** (`a56a1c29`): the report's EXPLAIN step runs only on request, and the digest zone list is read once a day.
- **Step 2** (`1479b639`): prefetch on busy lists happens only when the member shows intent, the connected feed polls less often, and the online peak is recorded.
- Steps 1 and 2 went out together in deploy run 43424568840.
- **Item 2** (`67641276`): one auth and access read per Server Action call. Deploy run 43473064128.
- **Item 3:** a short shared cache for data that is the same for every viewer. Deploy run 43575344907.
- **Item 4:** impressions batched every 15–30 s. Deploy run 43580400406.
- **Item 1:** engagement counters kept on write. Migration run 43584440282, deploy run 43586589104.

## Round P3: capacity and media (25 Oct – 7 Nov)
- **CloudFront page cache** for signed-out pages: edge recovery apply. Rearm `2431f3e8`.
- **Scaling and budget:** web tasks scale on requests (at most 8), with alarms and a MediaConvert budget. Web resilience apply; rearm `1414be11`.
- **Capacity and media report:** read-only. It reports the Lambda quota, the public IPv4 list and whether `pg_stat_statements` is ready. Report at `750dd760`, rearm `f967289e`. The same runner (`capacity-media-report`) has since produced every read-only capacity and database report.
- **Course videos:** deploy 3 added MediaConvert renditions, an HLS player and 360p Data saver (`5ed6fa23`). Rearm `b6fc74d0`.
- **Signed-out load tests:** 3–7 Nov.
- **Run numbers** for the 25–26 Oct applies: **to verify** (those rearm commits don't name them).

## Private-reports lifecycle (17 Nov)
- **What:** an S3 lifecycle rule for the `private-reports/` prefix (`41ae6f46`). Runner `scripts/aws/private-reports-lifecycle.sh`.
- **Applied live:** arm PR #521 (`40d2a508`), run 44263156985, back to `plan` in `3cf9ade9`.
- **How long a report is kept:** **to verify** in the rule.

## Lambda Node.js 22 → 24 (aim: January)
- **Status:** not started.
- **Lambdas on `nodejs22.x`:**
  - `infra/aws/app/auth.tf`;
  - `aurora-app-role.tf`;
  - `realtime.tf` (3);
  - `cognito-email-sender.tf`;
  - `aurora-capacity.tf`.
- **Arm:** yes, through the runner that owns each Lambda.
- **AWS end-of-support date for Node.js 22 on Lambda:** **to verify**.

## Retire the pinned social worker image (decided 8 Dec, not started)
- **Problem:**
  - Each staging deploy now runs the outbox and notification workers on the app image.
  - `scripts/aws/social-events-image-tag.txt` still pins `social-fa01f372…` from September.
  - Terraform's worker services ignore task-definition changes, so the pin only feeds the revision Terraform manages.
  - A rollback to that revision, or a recreated service, would run September code, including the hourly billing job.
- **Decision:** the workers' baseline should follow the deployed app image.
- **Plan:**
  - The deploy records the image tag it put live.
  - `scripts/aws/worker-drift-plan.sh` and `scripts/aws/realtime-fanout-infra.sh` read that tag instead of the pin.
  - The social parity audit compares the workers with the web service's image.
  - The pin and the separate social image workflow are retired.
- **Arm:** yes. The worker drift plan and fan-out runner applies, then a deploy.
- **When:** after billing Round 2, migration 0119 and the next deploy.

## Faster signed-out public pages (SEO audit, 9 Dec; steps 1–3 approved, nothing armed)
- **Finding (owner, from Google PageSpeed / CrUX):**
  - Real mobile visitors wait 3.5 s for the home page's main content (LCP).
  - Time to first byte (TTFB) is 1.5 s.
- **What is already live (checked 9 Dec):**
  - The Round P3 page cache works for real browser page loads.
    - The proxy marks signed-out loads of `/`, `/jobs`, a job, a course, `/privacy` and `/terms` as `public, s-maxage=60, stale-while-revalidate=240`.
    - Organization pages get `s-maxage=300, stale-while-revalidate=600` and are cleared on every edit.
  - A cache hit answered in 0.07–0.11 s from a test machine. A miss took 0.3–1.4 s.
  - A request that doesn't look like a browser page load (no `Sec-Fetch-Dest: document` or `Accept: text/html`, e.g. curl) gets `private, no-store` by design. That is what the audit saw.
- **Why real visitors still miss:**
  1. **Short cache life:** after 60 s fresh plus 240 s stale, the copy is gone. With today's traffic, most visitors arrive after that and wait for a full render.
  2. **Every query string is its own copy:** links from ads and social sites (`utm_*`, `fbclid`, `gclid`) never hit. The app does not read these on the server; analytics in the browser still sees the full address.
  3. **Each CloudFront location keeps its own copy:** the same page missed twice before it hit.
  4. **`/learn` is never cached.** It is not on the list.
  5. **Signed-in visitors are never cached.** That stays as it is.
- **Content (LCP) after the first byte:**
  - On a phone, the home page's largest element is the headline. It fades in, so it counts as painted only after its entrance animation.
  - The hero photo is hidden below 768 px but still preloaded on phones (about 58 KB).
  - Every public page loads about 1.1 MB of JavaScript (about 350 KB compressed). About 79% of it is unused when the page loads (Chrome coverage).
- **Plan:**
  - **Step 1, app (deploy arm):**
    - Keep pages fresh for 60 s, but let CloudFront serve the stored copy while it refreshes for much longer (e.g. 1 hour; the owner chooses the length).
    - Add `/learn`.
    - Clear `/jobs`, the job, `/learn` and the course from CloudFront when a job or course is published, edited, closed or removed, using the organization-page clearing that already exists.
    - After each deploy, clear the public pages so no stored page points at the old build's files.
  - **Step 2, edge (arm on the runner that owns the page cache policy, `scripts/aws/edge-recovery.sh`):**
    - Raise the page policy's 300 s maximum if CloudFront needs it for the longer stale time (**to verify**).
    - Drop tracking parameters from page requests in the existing viewer-request function.
    - Optional: CloudFront Origin Shield, so all locations share one copy. This adds a monthly cost and needs the owner's OK on the number.
  - **Step 3, app (same deploy as step 1, or the next one):**
    - No entrance animation on the hero headline.
    - No hero photo preload on phones.
    - A bundle check, then keep signed-in-only code (realtime, notifications and similar) and below-the-fold widgets out of the first load on signed-out pages.
  - **Step 4, later:** make a miss cheaper. Every page renders per request because of the CSP nonce, and shared layouts read the session.
- **Security trade-off:**
  - A cached page shares one CSP nonce with every signed-out visitor for as long as it is stored. Today that is up to 5 minutes, or 15 for organization pages.
  - A longer stale time stretches that. It only matters if a cached page has an HTML injection bug.
- **Owner's decisions (9 Dec):**
  - Steps 1–3 are approved.
  - The stale window is 1 hour, for signed-out public pages only; signed-in pages stay uncached.
  - This session makes the landing changes. The SEO session stays on metadata, headings and structured data.
  - Origin Shield waits until its monthly cost has been shown.
  - Order: the payment 1 retry, then 0119, then the deploy, at least 1 hour from any Round 2 charge.
- **Expected effect (estimates):**
  - TTFB at p75: from 1.5 s to about 0.5–0.8 s.
  - LCP at p75: from 3.5 s to about 2.0–2.5 s.
  - These depend on how many signed-out visits become hits.
  - CrUX is a 28-day average, so the field numbers move over about 4 weeks. PageSpeed lab numbers move at once.
- **Cost:** steps 1–3 add nothing; invalidations stay within the 1,000 free paths a month. Origin Shield is the only item with a monthly cost.
- **Split with the SEO session:** the "Sea N Shore SEO" session does page-level SEO and touches no infra or billing.

## Mobile app edge (approved 14 Dec; live 16 Dec)
- **What** (`scripts/aws/mobile-edge-infra.sh`, plan checked by `scripts/aws/check-mobile-edge-plan.py`):
  - a Cognito "mobile" app client: no secret, password and SRP sign-in, refresh token rotation, Google sign-in back to
    the app only (the store app's scheme, and the staff test APK's `net.seanshore.app.preview`);
  - CloudFront `/api/mobile/*`: the Authorization header reaches the app (`mobile_api` cache policy, https-only);
  - WAF: `PerBearerRateLimit` (1,000 requests per 5 minutes per token, about $1 a month), `PerIpRateLimit` skips
    requests with a bearer token (as it skips the session cookie; `PerIpCeiling` still applies), and the body-XSS block
    skips a JSON POST with a bearer token to the app's exact text routes (messages, reports, posts, comments) and
    `account/delete` (added 15 Dec for in-app account deletion: its body may carry the password).
- **Order** (after the 16 Dec trial payment): the 0123 migration arm, this apply arm, a PR that passes the printed
  client id to the web task as `AWS_COGNITO_MOBILE_CLIENT_ID`, then a deploy arm.
- **Done 16 Dec:**
  - 0123 migration applied (run 49780359763);
  - edge applied (run 49786836329): drift-free, client, WAF (`PerBearerRateLimit`, capacity 813), policy and behavior
    all verified. The run's last probe failed only because its made-up token was not JWT-shaped, so the app read it as
    no token. A JWT-shaped token through CloudFront gets `Bearer error="invalid_token"`, so the header reaches the app.
    The probe now uses a JWT-shaped token;
  - the client id is set on the web task (`.github/workflows/aws-staging-deploy.yml`), live since the 16 Dec deploy
    (run 49804518938): config 200 with `redirectUris`, a made-up token gets `invalid_token`, sign-in routes answer.
- Apple sign-in, Play Integrity, `.well-known` and `auth.seanshore.net` stay in January.
- `edge-recovery.sh` checks the new behavior and policy, and its live WAF check accepts the web ACL before and after
  this apply.

## Pre-Christmas app deploy (17 Dec; live)
- **Arm:** PR #782 (`d76e883d`) deployed feat `7213f755` once. Run 49982226097: gate, approval and deploy all passed.
  Back to `plan` in `6e741a28`. App code only: no Terraform, migration or new monthly cost.
- **What went out:**
  - mobile follow-ups: in-app account deletion (#765), the app's privacy wording (#766), the mobile jobs API (#767)
    and the in-app Help and Privacy views (#769);
  - billing: a merchant-side cancel and the paid-until date (#772);
  - Admin › All posts (#775), and for country admins through the existing Moderation section (#780): view shows
    posts by members from their countries, act can remove them. No new section, no migration;
  - Help how-to videos (#774, filled in #781): seven MP4s and posters in the staging media bucket under
    `help-videos/`. `/api/help-videos/<slug>/<asset>` redirects to a short-lived signed S3 link, so the bucket stays
    private and no CDN change was needed.
- **Checked after the deploy:** home, health, mobile config, `/help`, `/app-view/help` and `/app-view/privacy` answer
  200; `/admin/posts` sends a signed-out visitor to sign-in; `/help` lists all seven videos, and the video route
  returns signed links. Frames from videos 2 and 5 show no free-trial, plan-price or payment screen (video 5 mentions
  Pro once, with no price), so all seven keep `showsTrialOrPayment: false`.
- **Held until after 1 Jan:** #760–#764, #768 and #770, the 0125 migration and redirect arms, and the 0126
  notifications.

## Mobile interactions deploy (17 Dec; live)
- **Arm:** PR #787 deployed feat `fa3a9d3c` once. Run 50046658995: gate, approval and deploy all passed. Back to `plan`
  in `d8e794f6`. App code only: no Terraform, migration or new monthly cost.
- **What went out:** #784, the mobile API's signed video URLs and posters, likes, comments (`POST /api/mobile/v1/comments`,
  already on the firewall's bearer-token text exemption), the hashtag feed, and no false "Edited"; #786, the Privacy
  Policy's "How we use your information" in plain words.
- **Checked after the deploy:** site, health, mobile config, Help, Privacy and the app views answer 200; the new mobile
  routes ask for sign-in, and a made-up token gets `invalid_token`, including a comment with HTML in it (it reaches the
  app, not a firewall block); both Privacy pages show the new wording and none of the old.
- **Next:** freeze 24 Dec – 2 Jan apart from anything urgent. #785 (profile sections, Maritime Match, job filters)
  waits with #762 until after 1 Jan.

## Admin › All posts media deploy (17 Dec; live)
- **Arm:** PR #797 deployed feat once (merge `6151df78`). Run 50101622127 passed. Back to `plan` in `3f982181`. App code
  only: no Terraform, migration or new monthly cost.
- **What went out:** #796. Admin › All posts shows each post in full: photos at their own shape, videos with a poster,
  documents, polls, links, reposts, the full text with "Show more", reaction, comment and report counts, a Reported
  badge, and a "Has photos or videos" filter. Media links are signed on the server after the admin check; country
  admins still see only their countries.
- **Checked after the deploy:** site pages, health, mobile config and the app views answer 200; `/admin/posts` (with
  and without the filter) sends a signed-out visitor to sign-in.

## App-route batch (21 Dec; live)
- **Owner's decision (21 Dec):** deploy the app-route PRs as one batch before the freeze.
- **Merged into feat one by one**, each with Application verify green: #791 (notifications, with the allow-list that
  keeps admin and desk-work alerts out of the app, and single posts), #790 (search, organisation pages), #789
  (create a post), #792 (photos and files in messages), #794 (apply for jobs), #795 (Learn, free courses), #799
  (@mentions, per-reaction counts) and #793 (edit your own profile). The branches took feat by merge, not rebase,
  so nothing was force-pushed.
- **Arm:** PR #801 deployed feat `19500067` once (merge `fb67b0d5`). Run 50792994993 passed. Back to `plan` in
  `bfbbc682`. App code only: no Terraform, migration or new monthly cost.
- **Checked after the deploy:** all 19 new app routes answer 401 `auth_required`, both with no sign-in and with a
  made-up token, so each route is live and refuses strangers. Home, health, mobile config, Help, Privacy, Jobs, Learn
  and the app views answer 200; members-only pages send a signed-out visitor to sign-in. The signed-in check is the
  mobile session's, on the emulator.

## Notifications hotfix (21 Dec; live)
- **Found by the owner:** the app signed out right after sign-in. `GET /api/mobile/v1/notifications` read actor
  profiles with the website's cookie-bound `getAwsPublicProfilesByIds`. For an app request (bearer token, no cookie)
  that threw `AwsAuthenticationRequiredError`, which the app API answers as 401 `auth_required`.
- **Fix, #806:** read actors through `profileQueriesFor(user)`, as the feed already did. `POST /notifications/read`
  was not affected. New tests:
  - GET /notifications works with a bearer user and no website cookie;
  - a contract test: `production-*.ts` adapters take only the `...For(user)` versions from query modules, with four
    hand-checked exceptions.
- **The other seven routes of the batch** were checked for the same pattern; none had it.
- **Arm:** PR #808 deployed feat `25f65b18` once (merge `41c2d8a7`). Run 50889187190 passed. Back to `plan` in
  `ca2338d1`. App code only: no Terraform, migration or new monthly cost.
- **Checked after the deploy:**
  - health, home and mobile config answer 200;
  - `/api/mobile/v1/notifications` with no token or a made-up token, and `POST /notifications/read` with no token,
    answer 401 `auth_required`.

  The signed-in check is one sign-in on the staff build (mobile session).

## First January deploy (2–3 Jan; planned)
- **In it:** #802 (app live-connection and typing passes), #785, #798 with migration 0124 (push stays switched off),
  #800, the held PRs #760–#764, #768 and #770, and Sign in with Apple for the app (owner, 21 Dec: Apple rejects
  iPhone apps that offer Google sign-in without Apple's).
- **Before 2 Jan (no merges during the freeze):** bring each branch up to date with feat by merge, resolve the
  conflicts (#761 and #764 have some), run the full checks on the combined tree, and write the guarded runner for
  0124 (#798 has none yet). Build the two Apple PRs (below), the code one with migration 0127 and its runner. Every
  PR's CI green before 2 Jan.
- **2 Jan, in this order, one arm at a time, each guard back to `plan` before the next:**
  1. Merge into feat: #800, #760, #768, #770, #763, #762, #785, #802, then #798 and #764. Nothing changes live: every
     guard stays `plan`.
  2. Arm A: migration 0124 (app push tables), on feat's head.
  3. Arm B: migration 0125 (test accounts), on feat's head after A's rearm. Then arm F: migration 0127 (the Apple
     sign-in's bundle id column).
  4. Arm E: the Apple infra apply (below). Its plan goes to the owner first. It must come before the deploy: the web
     task will read the new parameters, and ECS can't start a task whose parameter doesn't exist.
  5. The owner sets the Apple key, team id and key id in Parameter Store (below). Until then Apple sign-in answers
     "not available" and the app hides the button, so the order is safe either way.
  6. Arm C: the staging deploy, on feat's head after E's rearm. Then the site checks, the new routes' checks, and
     `GET /api/mobile/v1/config` reporting Apple sign-in on. The mobile session signs in with Apple on an iPhone build.
- **3 Jan:** #761 (seaandshore.in in one hop). Its merge runs a plan, which goes to the owner first. Then arm D
  (`one-hop-once`), whose run checks the live redirects itself.
- **Not in it:** #684 (USD) and 0126 (join/approval/removal notifications).

### Sign in with Apple (first January deploy)
- **Already built and live:** the app route `POST /api/mobile/v1/auth/apple` (Apple's token checked, the code exchanged
  for Apple's refresh token, kept encrypted for the revocation Apple requires at account deletion), the
  `apple_sign_ins` table (in 0123, live), and the Cognito CUSTOM_AUTH Lambda's code
  (`infra/aws/app/lambda/cognito-apple-custom-auth.mjs`). Until its settings exist the route answers 503
  `not_available` and the app hides the button.
- **Code PR to build (mobile session's request, 21 Dec): the staff test build too.** Staff builds are
  `net.seanshore.app.preview`, and today only `net.seanshore.app` is accepted, so Apple sign-in can't be tested before
  submission. The identity token may name either bundle id. That sign-in's code exchange uses the token's own bundle
  id, and the `apple_sign_ins` row stores it, so the revocation at account deletion uses the same one. The new
  column is migration **0127** (additive; existing rows, of which there are none yet, mean the store app), with its
  own guarded runner and arm.
- **Infra PR to build (Terraform, applied with an arm, same pattern as `signup-protection.tf`):**
  - the Lambda from that code, with its role (read one SSM parameter), a 14-day log group and Cognito's permission
    to call it;
  - the user pool's three CUSTOM_AUTH triggers pointing at it (pre sign-up and the email sender stay as they are);
  - `ALLOW_CUSTOM_AUTH` on the app's Cognito client only (the website's client doesn't get it);
  - four free SSM parameters under `/sea-n-shore/staging/apple-sign-in/`: `proof-key` (generated by Terraform,
    shared by the web task and the Lambda), and `private-key`, `team-id` and `key-id`, created with the placeholder
    for the owner to set;
  - the web task reads the four through the execution role (`.github/workflows/aws-staging-deploy.yml`);
  - the runner's plan check (`check-mobile-edge-plan.py`) allows exactly these changes and refuses anything else.
- **Cost:** about $0 a month (a few Lambda calls, standard parameters, a small log group).
- **Owner's Apple Developer steps** (nothing goes in the repo or the chat):
  1. Identifiers › the App ID `net.seanshore.app` › turn on Sign in with Apple as the primary App ID. On
     `net.seanshore.app.preview`, turn it on grouped with `net.seanshore.app`, so one key and the same Apple user
     work for both.
  2. Keys › new key › tick Sign in with Apple › configure it for `net.seanshore.app` › download the `.p8` (Apple
     allows one download) and note the Key ID.
  3. The Team ID is under Membership.
  4. After the infra apply: Parameter Store › paste the whole `.p8` into `private-key`, and set `team-id` and `key-id`.
- **No Services ID or return URL:** the app uses Apple's native sheet, so the client id is the bundle id.
- **Accounts:** an Apple sign-in matches the account recorded before, else the account with that verified email, else
  creates one (as Google sign-in in the app does). Apple's private relay addresses are allowed: the pre-sign-up
  Lambda never blocks admin-created accounts. `APPLE_TEAM_ID` also feeds App Attest, which stays inactive while app
  sign-up (`MOBILE_APP_SIGN_UP_ENABLED`) is off.
- **After it:** the app routes in the order of `docs/mobile-app-route-plan.md`, starting with onboarding and the
  firewall's `profile` and `support` paths.
## seaandshore.in in one hop (live 23 Dec, run 51284634838)
- **What:** the redirect function of seaandshore.in (and www) sends visitors straight to `https://seanshore.net`
  instead of `https://seanshore.in`, which redirected again. Same old-page map (`/FAQs` → `/help`, ...), query
  string kept. Only the function's code changes; the redirect distribution, seanshore.in and the main
  distribution are not touched. seanshore.in keeps redirecting to seanshore.net (permanent).
- **Apply:** `scripts/aws/seaandshore-domain.sh`, guard `scripts/aws/seaandshore-domain-action.txt` set to
  `one-hop-once <sha>` (owner-merged arm). The plan must be exactly that one function update; then it checks the
  LIVE function code, the unchanged distribution, and seaandshore.in/www over http and https.
- **Not in this step:** seanshore.ph/.nl/.si (console redirect, `domain-move.tf`) still go through seanshore.in.
  Their function is a fixed file imported byte for byte, Terraform does not publish it (`publish` is ignored), and
  Phase 2 plans to move those names to one Terraform redirect distribution.

## Recent CI-only changes (no AWS change)
- **25-minute wait (8 Dec, #691):** every exact-head wait for AWS Infrastructure CI allows 25 minutes instead of 15.
- **Flaky sign-in test (16 Dec, #779):** the challenge-tamper test now always changes the token; before, it left it
  unchanged in about 1 run in 60.
- **Manual-only audits (8 Dec, #693):** "AWS Independence Readiness" and "AWS Social Event Parity Audit" now run only when started by hand. The readiness audit expects the 14-day Aurora backups. The social parity check is now out of date (see the item above).
