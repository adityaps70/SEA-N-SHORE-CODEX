import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { crc32, inflateSync } from 'node:zlib'
import { guardAction } from './guard-value.mjs'

const actionPath = 'scripts/aws/realtime-e2e-action.txt'
const workflowPath = '.github/workflows/aws-realtime-e2e.yml'
const browserPath = 'scripts/aws/realtime-staging-e2e.mjs'
const ssmPath = 'scripts/aws/realtime-e2e-ssm.mjs'
const remotePath = 'scripts/aws/realtime-e2e-remote.sh'

test('realtime e2e is branch-scoped and guarded by plan, run-once, bounded connect probe, targeted cleanup-once, or read-only connect diagnosis', () => {
  assert.equal(existsSync(actionPath), true)
  const action = guardAction(readFileSync(actionPath, 'utf8'))
  assert.ok(
    action === 'plan'
      || action === 'run-once'
      || action === 'run-once-net'
      || action === 'messaging-once'
      || action === 'probe-connect-once'
      || /^cleanup-once:[0-9]+$/.test(action)
      || /^diagnose-connect-once:[0-9]+$/.test(action),
  )
  for (const path of [workflowPath, browserPath, ssmPath, remotePath]) {
    assert.equal(existsSync(path), true, `${path} must exist`)
  }
  const workflow = readFileSync(workflowPath, 'utf8')
  assert.match(workflow, /feat\/aws-native-phase-0-1/)
  assert.match(workflow, /realtime-e2e-action\.txt/)
  assert.match(workflow, /run-once/)
  assert.match(workflow, /probe-connect-once/)
  assert.match(workflow, /cleanup-once:/)
  assert.match(workflow, /diagnose-connect-once:/)
  assert.match(workflow, /run_probe/)
  assert.match(workflow, /cleanup_source_run_id/)
  assert.match(workflow, /diagnostic_source_run_id/)
  assert.match(workflow, /Wait for exact-head AWS Infrastructure CI/)
  assert.match(workflow, /Guard push E2E against a moved branch/)
  assert.match(workflow, /environment:\s*staging/)
  assert.match(workflow, /310356785722/)
  assert.doesNotMatch(workflow, /992382634586/)
})

test('realtime e2e proves canonical message and read-cursor fanout over authenticated websocket', () => {
  const browser = readFileSync(browserPath, 'utf8')
  const remote = readFileSync(remotePath, 'utf8')
  const workflow = readFileSync(workflowPath, 'utf8')
  assert.match(browser, /\/auth\/sign-up/)
  assert.match(browser, /\/auth\/sign-in/)
  assert.match(browser, /\/api\/realtime\/ticket/)
  assert.match(browser, /new WebSocket/)
  assert.match(browser, /message\.created/)
  assert.match(browser, /conversation\.read_cursor_advanced/)
  assert.match(browser, /Write a message/)
  assert.match(browser, /Send message/)
  assert.match(browser, /input\[name="slug"\]/)
  assert.doesNotMatch(browser, /Profile address/)
  assert.doesNotMatch(browser, /message-read-sentinel/)
  // Round H (d8eeb613): the badge says "1 unread message" (pluralized), and per-message buttons name whose message it is.
  assert.match(browser, /\[aria-label="1 unread message"\]:visible/)
  assert.doesNotMatch(browser, /1 unread messages/)
  assert.match(browser, /'More actions for your message'/)
  assert.match(browser, /`Reply to \$\{users\.sender\.fullName\}'s message`/)
  assert.match(browser, /`React to \$\{users\.sender\.fullName\}'s message`/)
  assert.doesNotMatch(browser, /(More actions for|Reply to|React to) message /)
  assert.match(browser, /Unread conversation with/)
  assert.match(browser, /REALTIME_E2E_UNREAD_BADGE_CLEARED=true/)
  assert.match(browser, /malformed/i)
  const senderConversationLoad = browser.indexOf("senderPage.goto(`${siteUrl}/messages/${conversationId}`")
  const senderProbeOpen = browser.indexOf("openProbeSocket(senderPage, 'sender')")
  const recipientInboxLoad = browser.indexOf("recipientPage.goto(`${siteUrl}/messages`")
  const recipientProbeOpen = browser.indexOf("openProbeSocket(recipientPage, 'recipient')")
  const recipientConversationOpen = browser.indexOf("recipientPage.getByRole('link', { name: `Open conversation with ${users.sender.fullName}` })")
  assert.ok(senderConversationLoad >= 0 && senderProbeOpen > senderConversationLoad, 'sender probe socket must open after conversation navigation')
  assert.ok(recipientInboxLoad >= 0 && recipientProbeOpen > recipientInboxLoad, 'recipient probe socket must open after inbox navigation')
  assert.ok(recipientConversationOpen > recipientProbeOpen, 'recipient must open the unread conversation only after the message arrives')
  assert.match(remote, /public\.connections/i)
  assert.match(remote, /public\.conversations/i)
  assert.match(remote, /public\.messages/i)
  assert.match(remote, /public\.event_outbox/i)
  assert.match(remote, /dynamodb/i)
  assert.match(remote, /sqs/i)
  assert.match(remote, /cloudwatch/i)
  assert.match(remote, /last_read_message_id/i)
  assert.match(remote, /READ_CURSOR_AT_OR_AFTER_FOLLOWUP/)
  assert.doesNotMatch(remote, /READ_CURSOR_MATCH=\$\(cut -f9/)
  assert.match(remote, /REALTIME_E2E_DURABLE_READ_CURSOR_VERIFIED=true/)
  assert.match(remote, /REALTIME_E2E_DURABLE_MESSAGE_VERIFIED=true/)
  assert.match(remote, /REALTIME_E2E_INFRA_HEALTH_VERIFIED=true/)
  assert.match(workflow, /npx playwright install --with-deps chromium/)
})

test('realtime infra health SQS jq filter preserves the root object for both queue counters', () => {
  const remote = readFileSync(remotePath, 'utf8')
  const match = remote.match(/jq -e '([^']*ApproximateNumberOfMessages[^']*)' <<<"\$MAIN_ATTR"/)
  assert.ok(match, 'SQS health jq filter must be present')
  const sample = JSON.stringify({
    Attributes: {
      ApproximateNumberOfMessages: '0',
      ApproximateNumberOfMessagesNotVisible: '0',
    },
  })
  const result = spawnSync('jq', ['-e', match[1]], { input: sample, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
})

test('realtime infra health emits bounded numeric diagnostics without weakening zero-failure thresholds', () => {
  const remote = readFileSync(remotePath, 'utf8')
  for (const marker of [
    'REALTIME_INFRA_DIAG_DYNAMODB_CONNECTIONS=',
    'REALTIME_INFRA_DIAG_MAIN_QUEUE_VISIBLE=',
    'REALTIME_INFRA_DIAG_MAIN_QUEUE_NOT_VISIBLE=',
    'REALTIME_INFRA_DIAG_DLQ_VISIBLE=',
    'REALTIME_INFRA_DIAG_LAMBDA_ERRORS=',
    'REALTIME_INFRA_DIAG_LAMBDA_THROTTLES=',
    'REALTIME_INFRA_DIAG_FANOUT_BODY_LOG_HITS=',
  ]) {
    assert.match(remote, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  }
  assert.match(remote, /\[\[ "\$DLQ_VISIBLE" == 0 \]\]/)
  assert.match(remote, /\[\[ "\$LOG_HITS" == 0 \]\]/)
  assert.doesNotMatch(remote, /REALTIME_INFRA_DIAG_.*MESSAGE_BODY/)
  assert.doesNotMatch(remote, /REALTIME_INFRA_DIAG_.*SECRET/)
})

test('realtime Lambda health treats CloudWatch decimal zero as zero without accepting non-zero metrics', () => {
  const remote = readFileSync(remotePath, 'utf8')
  const match = remote.match(/jq -e --arg sum "\$SUM" '([^']*tonumber[^']*)' <<<null/)
  assert.ok(match, 'Lambda metric zero check must numerically coerce the CloudWatch Sum')
  for (const value of ['0', '0.0', '0.00']) {
    const result = spawnSync('jq', ['-e', '--arg', 'sum', value, match[1]], { input: 'null\n', encoding: 'utf8' })
    assert.equal(result.status, 0, `expected ${value} to be accepted as numeric zero: ${result.stderr || result.stdout}`)
  }
  for (const value of ['0.1', '1', '2.0']) {
    const result = spawnSync('jq', ['-e', '--arg', 'sum', value, match[1]], { input: 'null\n', encoding: 'utf8' })
    assert.notEqual(result.status, 0, `expected ${value} to be rejected as non-zero`)
  }
})

test('realtime authenticated connect probe is narrow, exact-head gated, and always cleaned up', () => {
  const workflow = readFileSync(workflowPath, 'utf8')
  const browser = readFileSync(browserPath, 'utf8')
  assert.match(workflow, /realtime-connect-probe:/)
  assert.match(workflow, /needs\.guard\.outputs\.run_probe == 'true'/)
  assert.match(workflow, /E2E_PHASE=connect-probe node scripts\/aws\/realtime-staging-e2e\.mjs/)
  assert.match(workflow, /Cleanup disposable Realtime connect probe data[\s\S]*if:\s*always\(\)/)
  assert.match(browser, /'connect-probe'/)
  assert.match(browser, /REALTIME_E2E_CONNECT_PROBE_RESULT=/)
  assert.match(browser, /openProbeSocket\(senderPage, 'connect_probe'\)/)

  const probeJobStart = workflow.indexOf('realtime-connect-probe:')
  const nextJobStart = workflow.indexOf('\n  realtime-cleanup:', probeJobStart)
  assert.ok(probeJobStart >= 0 && nextJobStart > probeJobStart, 'connect probe job must be independently bounded')
  const probeJob = workflow.slice(probeJobStart, nextJobStart)
  assert.doesNotMatch(probeJob, /verify-durable|verify-infra|E2E_PHASE=realtime|Prepare accepted disposable connection and conversation/)
})

test('realtime e2e cleanup is unconditional, missing-table resilient, and constrained to disposable identities', () => {
  const workflow = readFileSync(workflowPath, 'utf8')
  const remote = readFileSync(remotePath, 'utf8')
  assert.match(workflow, /if:\s*always\(\)/)
  assert.match(remote, /sea-n-shore-realtime-e2e-/)
  assert.match(remote, /to_regclass\('public\.conversations'\)/i)
  assert.match(remote, /to_regclass\('public\.conversation_participants'\)/i)
  assert.match(remote, /to_regclass\('public\.messages'\)/i)
  assert.match(remote, /delete from public\.messages/i)
  assert.match(remote, /delete from public\.conversation_participants/i)
  assert.match(remote, /delete from public\.conversations/i)
  assert.match(remote, /delete from public\.connections/i)
  assert.match(remote, /delete from public\.profiles/i)
  const messagingCleanupEnd = remote.indexOf('MESSAGING_TABLES_PRESENT')
  const connectionCleanup = remote.indexOf('DELETE FROM public.connections')
  assert.ok(messagingCleanupEnd >= 0 && connectionCleanup > messagingCleanupEnd, 'connection cleanup must proceed independently of messaging table presence')
  assert.match(remote, /admin-delete-user/)
  assert.match(remote, /REALTIME_E2E_CLEANUP_VERIFIED=true/)
})

test('realtime cleanup-only mode targets a prior disposable run without signup or onboarding', () => {
  const workflow = readFileSync(workflowPath, 'utf8')
  assert.match(workflow, /realtime-cleanup:/)
  assert.match(workflow, /needs\.guard\.outputs\.run_cleanup == 'true'/)
  assert.match(workflow, /E2E_SENDER_EMAIL=sea-n-shore-realtime-e2e-\$\{SOURCE_RUN_ID\}-sender@example\.com/)
  assert.match(workflow, /E2E_RECIPIENT_EMAIL=sea-n-shore-realtime-e2e-\$\{SOURCE_RUN_ID\}-recipient@example\.com/)
  assert.match(workflow, /node scripts\/aws\/realtime-e2e-ssm\.mjs cleanup/)
  const cleanupJob = workflow.slice(workflow.indexOf('realtime-cleanup:'))
  assert.doesNotMatch(cleanupJob, /E2E_PHASE=signup/)
  assert.doesNotMatch(cleanupJob, /E2E_PHASE=onboarding/)
})

test('realtime connect diagnosis is read-only, exact-head gated, and bounded to prior-run CloudWatch evidence', () => {
  const workflow = readFileSync(workflowPath, 'utf8')
  const remote = readFileSync(remotePath, 'utf8')
  assert.match(workflow, /realtime-connect-diagnostic:/)
  assert.match(workflow, /needs\.guard\.outputs\.run_diagnostic == 'true'/)
  assert.match(workflow, /SOURCE_RUN_ID:\s*\$\{\{ needs\.guard\.outputs\.diagnostic_source_run_id \}\}/)
  assert.match(workflow, /node scripts\/aws\/realtime-e2e-ssm\.mjs diagnose-connect/)
  assert.match(remote, /diagnose-connect\)/)
  assert.match(remote, /\/aws\/apigateway\/sea-n-shore-staging\/realtime/)
  assert.match(remote, /\/aws\/lambda\/sea-n-shore-staging-realtime-authorizer/)
  assert.match(remote, /\/aws\/lambda\/sea-n-shore-staging-realtime-connection/)
  assert.match(remote, /aws logs filter-log-events/)
  assert.match(remote, /REALTIME_E2E_CONNECT_DIAGNOSTIC_VERIFIED=true/)
  const diagnosticCase = remote.slice(remote.indexOf('diagnose-connect)'))
  assert.doesNotMatch(diagnosticCase, /admin-confirm-sign-up|admin-delete-user|rds-data execute-statement|dynamodb .*put|sqs .*send/i)
})


test('realtime remote shell is syntax-valid with one durable and one diagnostic case', () => {
  const syntax = spawnSync('bash', ['-n', remotePath], { encoding: 'utf8' })
  assert.equal(syntax.status, 0, syntax.stderr || syntax.stdout)
  const remote = readFileSync(remotePath, 'utf8')
  assert.equal((remote.match(/^  verify-durable\)$/gm) ?? []).length, 1)
  assert.equal((remote.match(/^  diagnose-connect\)$/gm) ?? []).length, 1)
  assert.equal((remote.match(/^esac$/gm) ?? []).length, 1)
})


test('realtime disposable usernames stay within onboarding limits', () => {
  const browser = readFileSync(browserPath, 'utf8')
  assert.match(browser, /const username = `rt-\$\{suffix\}-\$\{runId\}`/)
  assert.doesNotMatch(browser, /sns-realtime-\$\{suffix\}-\$\{runId\}/)
  assert.match(browser, /\/people\/rt-recipient-\$\{runId\}/)
  assert.match(browser, /\/people\/rt-sender-\$\{runId\}/)
})


test('realtime e2e has an isolated messaging-only mode for unread badge verification', () => {
  const workflow = readFileSync(workflowPath, 'utf8')
  const remote = readFileSync(remotePath, 'utf8')
  assert.match(workflow, /messaging-once/)
  assert.match(workflow, /messaging_only/)
  assert.match(workflow, /prepare-messaging/)
  assert.match(workflow, /Verify live authenticated realtime messaging/)
  assert.match(workflow, /needs\.guard\.outputs\.messaging_only != 'true'/)
  assert.match(remote, /^  prepare-messaging\)$/m)
  assert.match(remote, /insert into public\.connections/i)
  assert.match(remote, /status='accepted'|status = 'accepted'|'accepted'/i)
  assert.match(remote, /REALTIME_E2E_PREPARE_MESSAGING_VERIFIED=true/)
})


test('messaging-only verification proves live inbox and active-thread delivery without reload', () => {
  const workflow = readFileSync(workflowPath, 'utf8')
  const browser = readFileSync(browserPath, 'utf8')
  assert.match(workflow, /E2E_MESSAGING_ONLY/)
  assert.match(browser, /REALTIME_E2E_MESSAGE_CREATED_SIGNAL_VERIFIED=true/)
  assert.match(browser, /REALTIME_E2E_LIVE_INBOX_NO_RELOAD_VERIFIED=true/)
  assert.match(browser, /REALTIME_E2E_ACTIVE_THREAD_NO_RELOAD_VERIFIED=true/)
  assert.match(browser, /REALTIME_E2E_UNREAD_BADGE_CLEARED=true/)
  assert.match(browser, /REALTIME_E2E_READ_CURSOR_SIGNAL_VERIFIED=true/)
  assert.doesNotMatch(browser, /if \(messagingOnly\)/)
  const liveInboxMarker = browser.indexOf("console.log('REALTIME_E2E_LIVE_INBOX_NO_RELOAD_VERIFIED=true')")
  const activeThreadMarker = browser.indexOf("console.log('REALTIME_E2E_ACTIVE_THREAD_NO_RELOAD_VERIFIED=true')")
  assert.ok(liveInboxMarker >= 0, 'live inbox no-reload marker must exist')
  assert.ok(activeThreadMarker > liveInboxMarker, 'active-thread realtime proof must run after inbox proof')
})


test('realtime messaging failure captures outbox worker and fanout diagnostics before browser cleanup', () => {
  const browser = readFileSync(browserPath, 'utf8')
  const remote = readFileSync(remotePath, 'utf8')

  assert.match(browser, /spawnSync/)
  assert.match(browser, /realtime-e2e-ssm\.mjs/)
  assert.match(browser, /diagnose-message/)
  assert.match(browser, /REALTIME_E2E_BROWSER_UNREAD_COUNT=/)
  assert.match(browser, /REALTIME_E2E_BROWSER_UNREAD_BADGES=/)
  assert.match(browser, /REALTIME_E2E_BROWSER_VISIBILITY=/)
  assert.match(remote, /^  diagnose-message\)/m)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_RECIPIENT_LAST_READ_MESSAGE_ID=/)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_RECIPIENT_UNREAD_COUNT=/)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_LATEST_MESSAGE_ID=/)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_LATEST_MESSAGE_AT=/)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_READ_CURSOR_MATCH_LATEST=/)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_LAST_READ_EVENT_MESSAGE_ID=/)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_OUTBOX_TOTAL=/)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_OUTBOX_PUBLISHED=/)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_OUTBOX_WORKER_RUNNING=/)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_OUTBOX_WORKER_IMAGE=/)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_OUTBOX_WORKER_EVENT=/)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_OUTBOX_WORKER_IMAGE_AVAILABLE=/)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_MAIN_QUEUE_VISIBLE=/)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_DLQ_VISIBLE=/)
  assert.match(remote, /REALTIME_MESSAGE_DIAG_FANOUT_ERRORS=/)
  assert.match(remote, /REALTIME_E2E_MESSAGE_DIAGNOSTIC_VERIFIED=true/)
})


test('realtime messaging E2E covers rich composer, arbitrary reactions, replies, attachments and unsend', () => {
  const browser = readFileSync(browserPath, 'utf8')
  const remote = readFileSync(remotePath, 'utf8')

  assert.match(browser, /Add emoji/)
  assert.match(browser, /Insert 🫡/)
  assert.match(browser, /Custom emoji reaction/)
  assert.match(browser, /Use custom emoji/)
  assert.match(browser, /Reply to \$\{users\.sender\.fullName\}'s message/)
  assert.match(browser, /Replying to message/)
  assert.match(browser, /input\[type="file"\]/)
  assert.match(browser, /Ready to send/)
  assert.match(browser, /Edit message/)
  assert.match(browser, /Save edit/)
  assert.match(browser, /Unsend message/)
  assert.match(browser, /message\.updated/)
  assert.match(browser, /REALTIME_E2E_EMOJI_MESSAGE_VERIFIED=true/)
  assert.match(browser, /REALTIME_E2E_REPLY_VERIFIED=true/)
  assert.match(browser, /REALTIME_E2E_PHOTO_ATTACHMENT_VERIFIED=true/)
  assert.match(browser, /REALTIME_E2E_FILE_ATTACHMENT_VERIFIED=true/)
  assert.match(browser, /REALTIME_E2E_CUSTOM_REACTION_VERIFIED=true/)
  assert.match(browser, /REALTIME_E2E_EDIT_VERIFIED=true/)
  assert.match(browser, /REALTIME_E2E_UNSEND_VERIFIED=true/)

  assert.match(remote, /message_reactions/i)
  assert.match(remote, /attachment_storage_path/i)
  assert.match(remote, /reply_to_message_id/i)
  assert.match(remote, /edited_at is not null/i)
  assert.match(remote, /deleted_at is not null/i)
  assert.match(remote, /event_type='message\.updated'/i)
  assert.match(remote, /REALTIME_E2E_DURABLE_RICH_MESSAGING_VERIFIED=true/)
  assert.match(remote, /order by occurred_at desc, id desc/i)
  assert.doesNotMatch(remote, /event_outbox[\s\S]{0,240}order by created_at desc/i)
  assert.match(remote, /sea-n-shore-staging-310356785722-media/)
})

test('domain move check B: run-once-net is the same full E2E on https://seanshore.net, only while it is a listed alias', () => {
  const workflow = readFileSync(workflowPath, 'utf8')
  const net = workflow.slice(workflow.indexOf('            run-once-net)'), workflow.indexOf('            messaging-once)'))
  assert.match(net, /echo 'run_e2e=true'/)
  assert.match(net, /echo 'site_alias=seanshore\.net'/)
  assert.match(net, /echo 'messaging_only=false'/)
  assert.match(workflow, /site_alias: \$\{\{ steps\.guard\.outputs\.site_alias \}\}/)
  // Only the full E2E job reads the alias; the connect probe, cleanup and diagnosis keep the canonical site.
  assert.equal(workflow.match(/SITE_ALIAS: \$\{\{ needs\.guard\.outputs\.site_alias \}\}/g).length, 1)
  const job = workflow.slice(workflow.indexOf('  realtime-e2e:\n'), workflow.indexOf('  realtime-connect-probe:\n'))
  assert.match(job, /SITE_ALIAS: \$\{\{ needs\.guard\.outputs\.site_alias \}\}/)
  assert.match(job, /\[\[ "\$SITE_ALIAS" == seanshore\.net \]\] && grep -qx "\$SITE_ALIAS" scripts\/aws\/site-alias-hosts\.txt \|\| \{/)
  assert.match(job, /SITE="https:\/\/\$SITE_ALIAS"/)
  assert.match(workflow, /- scripts\/aws\/e2e-site-host\.mjs/)
  const browser = readFileSync(browserPath, 'utf8')
  assert.match(browser, /import \{ stayOnSite \} from '\.\/e2e-site-host\.mjs'/)
  assert.match(browser, /const assertStayedOnSite = stayOnSite\(browser, siteUrl\)/)
  assert.match(browser, /\n  assertStayedOnSite\(\)\n/)
})

test('browser E2E scripts find the password field exactly (the auth pages also have a "Show password" button)', () => {
  const scripts = readdirSync('scripts/aws').filter((name) => /-staging-e2e\.mjs$/.test(name))
  assert.ok(scripts.length >= 5)
  for (const name of scripts) {
    const source = readFileSync(`scripts/aws/${name}`, 'utf8')
    assert.doesNotMatch(source, /getByLabel\('Password'\)/, `${name}: getByLabel('Password') also matches "Show password"`)
  }
})

// Round ARCH broadcast fix (1201db39): a new post's hint reaches only the author's network, a like's or comment's only
// the post's author, and a hint never re-renders the page. Realtime run 46165639753 (seanshore.net) still clicked the
// old "Post" button; the social journey now connects first, posts with "Post Update", reads new posts through
// "N new posts" in the Recent feed, and checks likes and comments on a fresh page.
test('realtime social journey follows the audience-scoped feed hints', () => {
  const browser = readFileSync(browserPath, 'utf8')
  const social = browser.slice(browser.indexOf('async function socialJourney()'), browser.indexOf('async function realtimeJourney()'))
  const accept = social.indexOf("waitForSignal(senderPage, 'social_sender_connection', 'connection.accepted')")
  const post = social.indexOf("getByRole('button', { name: 'Post Update', exact: true })")
  assert.ok(accept > 0 && post > accept, 'the members connect before the post, so the hint has an audience')
  assert.doesNotMatch(social, /name: 'Post', exact: true/)
  assert.match(social, /getByRole\('menuitem', \{ name: 'Cancel request' \}\)/)
  // Run 46229416682: the footer also has a "More" button; the relationship menu's is the one with aria-haspopup="menu".
  assert.match(social, /getByRole\('button', \{ name: 'More', exact: true \}\)\.and\(senderPage\.locator\('\[aria-haspopup="menu"\]'\)\)/)
  assert.match(social, /getByRole\('button', \{ name: 'Message', exact: true \}\)/)
  assert.match(social, /getByRole\('button', \{ name: \/\^\\d\+ new posts\?\$\/ \}\)/)
  assert.match(social, /expectOnFreshHome\(senderContext, socialPostBody/)
  assert.match(social, /name: \/\^\(Repost\|Share\)\$\//)
  assert.match(browser, /radio', \{ name: 'Recent' \}/)
  for (const marker of ['CONNECTION_ACCEPTED', 'FEED_POST_CREATED', 'FEED_REACTION_TOGGLE', 'FEED_COMMENT', 'FEED_REPOST', 'SOCIAL_RECONNECT_CONVERGENCE', 'SOCIAL_BROWSER']) {
    assert.match(social, new RegExp(`REALTIME_E2E_${marker}_VERIFIED=true`))
  }
  for (const signal of ['connection.accepted', 'feed.post_created', 'feed.post_reaction_changed', 'feed.post_comments_changed', 'feed.post_reposted']) {
    assert.match(social, new RegExp(`assertSocialSignalMetadataOnly\\([^)]*'${signal.replace('.', '\\.')}'`))
  }
})

// Runs 46234922161 and 46281082919 (seanshore.net): Cancel request stayed disabled after Connect. The proof still
// fails in that case, but first reports what the Connect Server Action answered and whether a reload enables it.
test('realtime connect step diagnoses a locked Cancel request and still fails', () => {
  const browser = readFileSync(browserPath, 'utf8')
  const social = browser.slice(browser.indexOf('async function socialJourney()'), browser.indexOf('async function realtimeJourney()'))
  assert.match(social, /const recipientProfilePath = `\/people\/rt-recipient-\$\{runId\}`/)
  assert.match(social, /const connectDiagnostics = watchConnectAction\(senderPage, recipientProfilePath\)/)
  const diag = social.slice(social.indexOf('} catch (error) {'), social.indexOf('connectDiagnostics.stop()'))
  assert.match(diag, /await connectDiagnostics\.report\(\)/)
  assert.match(diag, /REALTIME_E2E_CONNECT_DIAG_CANCEL_ENABLED_AFTER_RELOAD=/)
  assert.match(diag, /\n      throw error\n/)
  const helper = browser.slice(browser.indexOf('function watchConnectAction('), browser.indexOf('// Run 46296326633'))
  assert.match(helper, /x-action-revalidated/)
  assert.match(helper, /\.slice\(0, 160\)/)
  assert.doesNotMatch(helper, /request\.postData|response\.text\(\)|response\.body\(\)/)
})

// Run 46290032798: the Connect answer (200, revalidated) re-rendered the profile and remounted its controls, which
// closed the More menu the proof had opened ~0.5 s after Connect. The proof waits for that answer, then reopens the
// menu if it closed, and still needs Cancel request enabled within 20 s.
test('realtime connect step waits for the Connect answer before checking Cancel request', () => {
  const browser = readFileSync(browserPath, 'utf8')
  const social = browser.slice(browser.indexOf('async function socialJourney()'), browser.indexOf('async function realtimeJourney()'))
  const waitIndex = social.indexOf('const connectAnswered = senderPage.waitForResponse(')
  const clickIndex = social.indexOf("getByRole('button', { name: 'Connect', exact: true }).click()")
  const awaitIndex = social.indexOf('await connectAnswered')
  const checkIndex = social.indexOf('await expect(cancelRequest).toBeEnabled({ timeout: 2_000 })')
  assert.ok(waitIndex > 0 && clickIndex > waitIndex, 'listen for the answer before clicking Connect')
  assert.ok(awaitIndex > clickIndex && checkIndex > awaitIndex, 'check Cancel request only after the answer')
  assert.match(social, /response\.request\(\)\.method\(\) === 'POST' && new URL\(response\.url\(\)\)\.pathname === recipientProfilePath/)
  assert.match(social, /if \(!\(await cancelRequest\.isVisible\(\)\)\) await relationshipMenu\.click\(\)/)
  assert.match(social, /\}\)\.toPass\(\{ timeout: 20_000 \}\)/)
})

// Run 46296326633 (seanshore.net): the recipient's probe socket got feed.post_created, but "N new posts" never
// showed. The proof still fails then, but first reports counts only: which page sockets got the hint, the count
// checks after it, the feed's articles before the post, the tab's visibility, and the post after a fresh load.
test('realtime new-posts step diagnoses a missing "N new posts" and still fails', () => {
  const browser = readFileSync(browserPath, 'utf8')
  const social = browser.slice(browser.indexOf('async function socialJourney()'), browser.indexOf('async function realtimeJourney()'))
  const watchIndex = social.indexOf('const newPostsDiagnostics = watchNewPostsHint(recipientPage)')
  const homeIndex = social.indexOf('await openRecentHome(recipientPage)', watchIndex)
  const markIndex = social.indexOf('await newPostsDiagnostics.markBeforePost()')
  const postIndex = social.indexOf("getByRole('button', { name: 'Post Update', exact: true })")
  assert.ok(watchIndex > 0 && homeIndex > watchIndex, "watch the recipient's sockets before its home page opens")
  assert.ok(markIndex > homeIndex && postIndex > markIndex, 'count the feed before the post')
  const clickIndex = social.indexOf("getByRole('button', { name: /^\\d+ new posts?$/ }).click({ timeout: 30_000 })")
  const diag = social.slice(clickIndex, social.indexOf('newPostsDiagnostics.stop()'))
  assert.match(diag, /await newPostsDiagnostics\.report\(\)/)
  assert.match(diag, /REALTIME_E2E_NEWPOSTS_DIAG_POST_VISIBLE_AFTER_RELOAD=/)
  assert.match(diag, /\n      throw error\n/)
  const helper = browser.slice(browser.indexOf('function watchNewPostsHint('), browser.indexOf('// A card shows its comments'))
  for (const marker of ['FEED_ARTICLES_BEFORE', 'VISIBILITY', 'SOCKETS', 'SOCKET hints=', 'ACTIONS_AFTER_HINT', 'ACTION status=']) {
    assert.match(helper, new RegExp(`REALTIME_E2E_NEWPOSTS_DIAG_${marker}`))
  }
  // Counts and statuses only: never a frame, a request or a response body. Run 46366630671 added two numbers read
  // from the count action (its "since" age and its ok/count answer), only through the two parsers pinned below.
  assert.doesNotMatch(helper, /console\.log\([^)]*(frame\.payload|request\.postData|response\.text|response\.body|\.answer\b[^?])/)
  assert.doesNotMatch(helper, /response\.body\(\)/)
  assert.equal((helper.match(/request\.postData\(\)/g) ?? []).length, 1)
  assert.match(helper, /newPostsSinceAgeSeconds\(request\.postData\(\), hintAt\)/)
  assert.equal((helper.match(/response\.text\(\)/g) ?? []).length, 1)
  assert.match(helper, /response\.text\(\)\.then\(\(text\) => \{ entry\.answer = newPostsCountAnswer\(text\) \}/)
})

test('the count diagnostics keep only numbers from the count action', async () => {
  const browser = readFileSync(browserPath, 'utf8')
  const parsers = browser.slice(browser.indexOf('function newPostsSinceAgeSeconds('), browser.indexOf('function watchNewPostsHint('))
  const load = new Function(`${parsers}; return { newPostsSinceAgeSeconds, newPostsCountAnswer }`)
  const { newPostsSinceAgeSeconds, newPostsCountAnswer } = load()
  const hintAt = Date.parse('2026-11-30T06:00:10.000Z')
  assert.equal(newPostsSinceAgeSeconds('[{"since":"2026-11-30T06:00:00.000Z"}]', hintAt), 10)
  assert.equal(newPostsSinceAgeSeconds('[{"since":"2026-11-30T06:05:10.000Z"}]', hintAt), -300)
  assert.equal(newPostsSinceAgeSeconds('[{"note":"Placeholder text"}]', hintAt), null)
  assert.equal(newPostsSinceAgeSeconds(null, hintAt), null)
  assert.deepEqual(newPostsCountAnswer('0:{"a":"$@1"}\n1:{"ok":true,"count":0}'), { ok: true, count: 0 })
  assert.deepEqual(newPostsCountAnswer('1:{"ok":false,"count":0}'), { ok: false, count: 0 })
  assert.equal(newPostsCountAnswer('1:{"ok":true,"page":{"posts":[]}}'), null)
  for (const result of [newPostsSinceAgeSeconds('[{"since":"2026-11-30T06:00:00.000Z"}]', hintAt), newPostsCountAnswer('1:{"ok":true,"count":3}')]) {
    assert.doesNotMatch(JSON.stringify(result), /[A-Za-z]{6,}/)
  }
})

// Run 46360032086 (seanshore.net): both of the recipient's sockets got the hint and the page asked for the count 2 s
// later (200), but its Recent feed had 0 posts on screen before the sender posted. A list that loads after the post
// already holds it, so "N new posts" stays at 0. openRecentHome now waits until Recent has loaded.
test('openRecentHome waits until Recent has loaded before the proof goes on', () => {
  const browser = readFileSync(browserPath, 'utf8')
  const helper = browser.slice(browser.indexOf('async function openRecentHome('), browser.indexOf('async function expectOnFreshHome('))
  const checked = helper.indexOf("toHaveAttribute('aria-checked', 'true'")
  const loaded = helper.indexOf(`page.locator('article, [data-testid="feed-end"]').first()).toBeVisible({ timeout: 30_000 })`)
  assert.ok(checked > 0 && loaded > checked, 'wait for a post or the end of Recent after Recent is chosen')
  const social = browser.slice(browser.indexOf('async function socialJourney()'), browser.indexOf('async function realtimeJourney()'))
  assert.ok(social.indexOf('await newPostsDiagnostics.markBeforePost()') < social.indexOf("getByRole('button', { name: 'Post Update', exact: true })"))
  assert.match(social, /REALTIME_E2E_NEWPOSTS_DIAG_POST_ALREADY_IN_FEED=/)
  // The app still renders the marker the helper waits for.
  assert.match(readFileSync('src/features/feed/components/home-feed.tsx', 'utf8'), /data-testid="feed-end"/)
})

// Run 46434034885 (seanshore.net): "N new posts", likes and comments passed; the repost check waited for two cards with
// the post, but Recent collapses reposts of the same content into one (Round G, getRecentFeedPage). The proof checks the
// one card marked "reposted", and reads the comment on the original through "View original post".
test('the repost and convergence checks expect Recent\'s one collapsed card', () => {
  const browser = readFileSync(browserPath, 'utf8')
  const social = browser.slice(browser.indexOf('async function socialJourney()'), browser.indexOf('async function realtimeJourney()'))
  assert.doesNotMatch(social, /length >= 2/)
  assert.doesNotMatch(social, /hasNotText: 'reposted'/)
  assert.match(social, /await expect\(repostedCard\(senderCheck, socialPostBody\)\)\.toBeVisible/)
  assert.match(social, /collapsed\.getByRole\('link', \{ name: 'View original post' \}\)\.click\(\)/)
  assert.match(browser, /filter\(\{ has: page\.getByText\('reposted', \{ exact: true \}\) \}\)/)
  // The app still collapses Recent's reposts and still links the original from the repost card.
  assert.match(readFileSync('src/features/feed/queries.ts', 'utf8'), /const contentId = row\.repost_of_post_id \?\? row\.id/)
  const card = readFileSync('src/features/feed/components/post-card.tsx', 'utf8')
  assert.match(card, /View original post/)
  assert.match(card, /'reposted with thoughts' : 'reposted'/)
})

// Run 46454593184 (seanshore.net): the whole social journey passed; on /messages the conversation list previews the
// newest message with the same text, so a page-wide getByText matched the preview and the bubble. Message text on
// /messages is checked in the thread's bubbles; the compact dock (its list or a chat, never both) stays page-wide.
test('message text on /messages is checked in the thread bubbles, not the list preview', () => {
  const browser = readFileSync(browserPath, 'utf8')
  const journey = browser.slice(browser.indexOf('async function realtimeJourney()'), browser.indexOf('} catch (error) {', browser.indexOf('async function realtimeJourney()')))
  assert.match(browser, /function threadMessage\(page, text\) \{\n  return page\.locator\('\[data-testid\^="message-bubble-"\]'\)\.getByText\(text, \{ exact: true \}\)/)
  for (const name of ['messageBody', 'unreadBurstTwoBody', 'unreadBurstThreeBody', 'followUpBody', 'editOriginalBody', 'editFinalBody', 'richReplyBody', 'richFileName']) {
    assert.match(journey, new RegExp(`threadMessage\\(recipientPage|senderPage, ${name}\\)`.replace('recipientPage|senderPage', '(?:recipientPage|senderPage)')), name)
    assert.doesNotMatch(journey, new RegExp(`Page\\.getByText\\(${name}, \\{ exact: true \\}\\)\\)\\.toBeVisible`), name)
  }
  // The dock check and the deleted-file checks stay page-wide.
  assert.match(journey, /recipientPage\.getByText\(dockFollowUpBody, \{ exact: true \}\)\)\.toBeVisible/)
  assert.match(journey, /recipientPage\.getByText\(richFileName, \{ exact: true \}\)\)\.toHaveCount\(0/)
  // The app still marks each bubble, and the list still previews the newest message.
  assert.match(readFileSync('src/features/messaging/components/message-thread.tsx', 'utf8'), /data-testid=\{`message-bubble-\$\{message\.id\}`\}/)
  assert.match(readFileSync('src/features/messaging/components/conversation-list.tsx', 'utf8'), /item\.lastMessageBody/)
})

// Run 46468723261 (seanshore.net): messaging passed through edit, emoji and reply; the photo never became "Ready to send".
// The fixture PNG's image data failed its CRC and zlib check, so Chromium could not decode it, and since Round P3 every
// photo is decoded and re-encoded (WebP) in the browser before upload. The fixture is a valid PNG, checked here.
test('the photo fixture is a valid PNG and arrives under its re-encoded WebP name', () => {
  const browser = readFileSync(browserPath, 'utf8')
  const encoded = /const onePixelPng = Buffer\.from\(\s*(?:\/\/[^\n]*\n\s*)*'([A-Za-z0-9+/=]+)'/.exec(browser)?.[1]
  assert.ok(encoded, 'the photo fixture is inline base64')
  const png = Buffer.from(encoded, 'base64')
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const types = []
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset)
    const type = png.subarray(offset + 4, offset + 8)
    const data = png.subarray(offset + 8, offset + 8 + length)
    assert.equal(png.readUInt32BE(offset + 8 + length), crc32(Buffer.concat([type, data])), `${type} CRC`)
    if (type.toString() === 'IDAT') assert.ok(inflateSync(data).length > 0)
    types.push(type.toString())
    offset += 12 + length
  }
  assert.deepEqual(types, ['IHDR', 'IDAT', 'IEND'])
  assert.match(browser, /const richPhotoSentName = `bridge-\$\{runId\}\.webp`/)
  assert.match(browser, /getByRole\('img', \{ name: richPhotoSentName \}\)/)
  // The app still re-encodes message photos, to WebP first.
  const downscale = readFileSync('src/lib/images/downscale-image.ts', 'utf8')
  assert.match(downscale, /message: 2048/)
  assert.match(readFileSync('src/features/messaging/components/message-composer.tsx', 'utf8'), /downscaleImage\(picked, 'message'\)/)
  // The diagnostics read the composer's own form and alert, not the page's last ones.
  const helper = browser.slice(browser.indexOf('async function expectAttachmentReady('), browser.indexOf('async function closeProbeSocket('))
  assert.match(helper, /page\.locator\('form'\)\.filter\(\{ has: page\.getByLabel\('Write a message', \{ exact: true \}\) \}\)/)
  assert.doesNotMatch(helper, /page\.getByRole\('alert'\)\.last\(\)|page\.locator\('form'\)\.last\(\)/)
})

// Run 46587771761 (seanshore.net): the whole browser journey passed (REALTIME_E2E_BROWSER_VERIFIED=true); the durable check
// then failed silently: it still looked for the photo as bridge-<run>.png (image/png), which the browser now stores as
// bridge-<run>.webp (image/webp). The durable phases also print their counts (numbers only) before checking them.
test('the durable check expects the re-encoded WebP photo and prints its counts before checking', () => {
  const remote = readFileSync(remotePath, 'utf8')
  const durable = remote.slice(remote.indexOf('  verify-durable)'), remote.indexOf('  verify-social-durable)'))
  assert.match(durable, /RICH_PHOTO_NAME="bridge-\$RUN_TOKEN\.webp"/)
  assert.match(durable, /attachment_name='\$RICH_PHOTO_NAME' AND attachment_mime_type='image\/webp'/)
  assert.match(durable, /\[\[ "\$PHOTO_STORAGE_PATH" == messages\/\*\/"\$CONVERSATION_ID"\/\*\.webp \]\]/)
  assert.doesNotMatch(durable, /bridge-\$RUN_TOKEN\.png|attachment_mime_type='image\/png'/)
  // The browser sends the same photo and expects the same name.
  assert.match(readFileSync(browserPath, 'utf8'), /const richPhotoSentName = `bridge-\$\{runId\}\.webp`/)
  const social = remote.slice(remote.indexOf('  verify-social-durable)'))
  for (const [section, marker, firstCheck] of [
    [durable, 'REALTIME_E2E_DURABLE_COUNTS', '[[ "$MSG_COUNT" == 1'],
    [durable, 'REALTIME_E2E_DURABLE_RICH_COUNTS', '[[ "$EMOJI_COUNT" == 1 ]]'],
    [social, 'REALTIME_E2E_SOCIAL_DURABLE_COUNTS', '[[ "$REACTION_COUNT" == 0 ]]'],
  ]) {
    const at = section.indexOf(`echo "${marker} `)
    assert.ok(at > 0 && at < section.indexOf(firstCheck), `${marker} is printed before its checks`)
    const line = section.slice(at, section.indexOf('\n', at))
    // Numbers only: every value is a *_COUNT (or the read-cursor flag), never a body, name, id or path.
    for (const value of line.match(/\$[A-Z_]+/g)) assert.match(value, /_COUNT$|^\$READ_CURSOR_AT_OR_AFTER_FOLLOWUP$/, `${marker} ${value}`)
  }
})

