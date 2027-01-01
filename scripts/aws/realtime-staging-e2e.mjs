import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chromium, expect } from '@playwright/test'
import { sendSignupTestRunHeader } from './e2e-signup-test-run.mjs'
import { stayOnSite } from './e2e-site-host.mjs'
import { chooseSeafarerMaster } from './e2e-onboarding.mjs'

const siteUrl = process.env.SITE_URL
const phase = process.env.E2E_PHASE
const runId = process.env.GITHUB_RUN_ID
const conversationId = process.env.E2E_CONVERSATION_ID
const messageBody = process.env.E2E_MESSAGE_BODY
const injectedBody = process.env.E2E_INJECTED_BODY
const socialPostBody = process.env.E2E_SOCIAL_POST_BODY
const socialCommentBody = process.env.E2E_SOCIAL_COMMENT_BODY
const users = {
  sender: { email: process.env.E2E_SENDER_EMAIL, password: process.env.E2E_SENDER_PASSWORD, fullName: process.env.E2E_SENDER_NAME },
  recipient: { email: process.env.E2E_RECIPIENT_EMAIL, password: process.env.E2E_RECIPIENT_PASSWORD, fullName: process.env.E2E_RECIPIENT_NAME },
}

assert.ok(siteUrl)
assert.ok(runId)
assert.ok(['signup', 'onboarding', 'connect-probe', 'social', 'realtime'].includes(phase))
for (const [key, user] of Object.entries(users)) {
  assert.match(user.email ?? '', new RegExp(`^sea-n-shore-realtime-e2e-[0-9]+-${key}@example\\.com$`))
  assert.ok((user.password ?? '').length >= 12)
  assert.ok(user.fullName)
}
if (phase === 'realtime') {
  assert.match(conversationId ?? '', /^[0-9a-f-]{36}$/)
  assert.ok(messageBody)
  assert.ok(injectedBody)
}
if (phase === 'social') {
  assert.ok(socialPostBody)
  assert.ok(socialCommentBody)
}

const browser = await chromium.launch()
const assertStayedOnSite = stayOnSite(browser, siteUrl)

async function signUp(user) {
  const context = await browser.newContext()
  // Our CI runs only: the secret test-run header (GitHub secret SIGNUP_TEST_RUN_KEY), to this site only.
  await sendSignupTestRunHeader(context, siteUrl)
  const page = await context.newPage()
  await page.goto(`${siteUrl}/auth/sign-up`, { waitUntil: 'networkidle' })
  await page.getByLabel('Full name').fill(user.fullName)
  await page.getByLabel('Email').fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: 'Create account' }).click()
  await page.waitForURL((url) => url.pathname === '/auth/sign-up' && url.searchParams.get('confirm') === '1', { timeout: 30_000 })
  await expect(page.getByRole('heading', { name: 'Confirm your email' })).toBeVisible()
  await context.close()
}

async function signInForOnboarding(page, user) {
  await page.goto(`${siteUrl}/auth/sign-in`, { waitUntil: 'networkidle' })
  await page.getByLabel('Email').fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL((url) => url.pathname === '/onboarding', { timeout: 20_000 })
}

async function completeProfessional(user, suffix) {
  const context = await browser.newContext()
  const page = await context.newPage()
  await signInForOnboarding(page, user)
  await chooseSeafarerMaster(page, { organisation: `Sea N Shore Realtime E2E ${suffix}` })
  const username = `rt-${suffix}-${runId}`
  assert.ok(username.length <= 30, `Realtime E2E username is too long: ${username}`)
  await page.locator('input[name="slug"]').fill(username)
  await expect(page.getByText('Username is available.', { exact: true })).toBeVisible({ timeout: 10_000 })
  const completeButton = page.getByRole('button', { name: 'Complete profile' })
  await expect(completeButton).toBeEnabled()
  await completeButton.click()
  await page.waitForURL((url) => url.pathname === '/home', { timeout: 20_000 })
  await context.close()
}

async function signInCompleted(page, user) {
  await page.goto(`${siteUrl}/auth/sign-in`, { waitUntil: 'networkidle' })
  await page.getByLabel('Email').fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL((url) => url.pathname === '/home', { timeout: 20_000 })
}

async function openProbeSocket(page, key) {
  return await page.evaluate(async ({ key }) => {
    const response = await fetch('/api/realtime/ticket', { method: 'POST', cache: 'no-store' })
    if (!response.ok) throw new Error(`ticket_http_${response.status}`)
    const payload = await response.json()
    const url = new URL(payload.webSocketUrl)
    url.searchParams.set('ticket', payload.ticket)
    const socket = new WebSocket(url.toString())
    globalThis[`__realtime_${key}_signals`] = []
    globalThis[`__realtime_${key}_socket`] = socket
    socket.onmessage = (event) => {
      try { globalThis[`__realtime_${key}_signals`].push(JSON.parse(event.data)) } catch {}
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('websocket_open_timeout')), 15_000)
      socket.onopen = () => { clearTimeout(timer); resolve() }
      socket.onerror = () => { clearTimeout(timer); reject(new Error('websocket_open_error')) }
    })
    return { webSocketUrl: payload.webSocketUrl, expiresAt: payload.expiresAt }
  }, { key })
}

async function expectAttachmentReady(page, label) {
  try {
    await expect(page.getByText('Ready to send', { exact: true })).toBeVisible({ timeout: 30_000 })
  } catch (error) {
    // Run 46468723261: the last form on the page is the footer's newsletter form and the last alert is the route
    // announcer, so read the message composer's own form and alert.
    const composer = page.locator('form').filter({ has: page.getByLabel('Write a message', { exact: true }) })
    const composerAlert = await composer.getByRole('alert').first().textContent({ timeout: 2_000 }).catch(() => null)
    const attachmentStatus = await composer.first().innerText({ timeout: 2_000 }).catch(() => null)
    console.log(`REALTIME_E2E_ATTACHMENT_STAGE=${label}`)
    console.log(`REALTIME_E2E_ATTACHMENT_COMPOSER_ERROR=${JSON.stringify(composerAlert)}`)
    console.log(`REALTIME_E2E_ATTACHMENT_FORM_STATE=${JSON.stringify(attachmentStatus?.slice(0, 500) ?? null)}`)
    throw error
  }
}

async function closeProbeSocket(page, key) {
  await page.evaluate((key) => {
    const socket = globalThis[`__realtime_${key}_socket`]
    if (socket && socket.readyState < 2) socket.close(1000, 'e2e-complete')
  }, key)
}

async function waitForSignal(page, key, eventType, minimumCount = 1) {
  await page.waitForFunction(({ key, eventType, minimumCount }) => {
    const signals = globalThis[`__realtime_${key}_signals`] ?? []
    return signals.filter((signal) => signal?.eventType === eventType).length >= minimumCount
  }, { key, eventType, minimumCount }, { timeout: 30_000 })
  return await page.evaluate(({ key, eventType }) => {
    const signals = globalThis[`__realtime_${key}_signals`] ?? []
    return signals.filter((signal) => signal?.eventType === eventType).at(-1)
  }, { key, eventType })
}

function assertSocialSignalMetadataOnly(signal, eventType, scope, forbiddenText = '') {
  assert.ok(signal)
  assert.equal(signal.eventType, eventType)
  assert.equal(signal.scope, scope)
  assert.equal(signal.schemaVersion, 1)
  assert.match(signal.eventId ?? '', /^[0-9a-f-]{36}$/)
  assert.ok(Number.isFinite(Date.parse(signal.occurredAt ?? '')))
  assert.equal('aggregateId' in signal, false)
  assert.equal('payload' in signal, false)
  assert.deepEqual(Object.keys(signal).sort(), ['eventId', 'eventType', 'occurredAt', 'schemaVersion', 'scope'].sort())
  if (forbiddenText) assert.equal(JSON.stringify(signal).includes(forbiddenText), false)
}

async function connectProbeJourney() {
  const senderContext = await browser.newContext()
  const senderPage = await senderContext.newPage()

  try {
    await signInCompleted(senderPage, users.sender)
    let result = 'opened'
    try {
      const ticket = await openProbeSocket(senderPage, 'connect_probe')
      assert.match(ticket.webSocketUrl, /^wss:/)
      await closeProbeSocket(senderPage, 'connect_probe')
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown_error'
      if (message.includes('websocket_open_timeout')) {
        result = 'websocket_open_timeout'
      } else if (message.includes('websocket_open_error')) {
        result = 'websocket_open_error'
      } else {
        throw error
      }
    }
    console.log(`REALTIME_E2E_CONNECT_PROBE_RESULT=${result}`)
  } finally {
    await senderContext.close()
  }
}

// Home in the Recent sort (newest first), remembered on the server for this member. Top for you serves a
// snapshot built on an earlier visit, so a post or repost made a moment ago may not be in it yet.
async function openRecentHome(page) {
  await page.goto(`${siteUrl}/home`, { waitUntil: 'domcontentloaded' })
  const recent = page.getByRole('radiogroup', { name: 'Sort the feed' }).getByRole('radio', { name: 'Recent' })
  await expect(recent).toBeVisible({ timeout: 20_000 })
  if ((await recent.getAttribute('aria-checked')) !== 'true') await recent.click()
  await expect(recent).toHaveAttribute('aria-checked', 'true', { timeout: 20_000 })
  // Run 46360032086: Recent loads in the browser after the switch, and the recipient's had 0 posts on screen when the
  // sender posted. A list that loads after the post already holds it, so "N new posts" (newer than the newest shown)
  // stays at 0. Wait until Recent has loaded: a post, or "You've reached the end of Recent".
  await expect(page.locator('article, [data-testid="feed-end"]').first()).toBeVisible({ timeout: 30_000 })
}

// A feed hint never re-renders the open page (Round ARCH), so the author checks a like or comment on a fresh
// page of the same session; the page holding the probe socket stays open.
async function expectOnFreshHome(context, postBody, check) {
  const page = await context.newPage()
  try {
    await openRecentHome(page)
    const card = page.locator('article').filter({ hasText: postBody }).first()
    await expect(card).toBeVisible({ timeout: 30_000 })
    await check(card)
  } finally {
    await page.close()
  }
}

// Records what the Connect button's Server Action did (a POST to the profile's own URL): status, response type,
// whether Next marked it as revalidated, how long it took, and the page's own errors. Status codes, header values
// and timings only; error text is cut short and never carries member data (the members are disposable).
function watchConnectAction(page, profilePath) {
  const actions = []
  const pageErrors = []
  const onRequest = (request) => {
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== profilePath) return
    actions.push({ request, startedAt: Date.now(), status: 'no-response', ms: null, type: null, revalidated: null })
  }
  const onResponse = (response) => {
    const entry = actions.find((item) => item.request === response.request())
    if (!entry) return
    entry.status = String(response.status())
    entry.ms = Date.now() - entry.startedAt
    entry.type = (response.headers()['content-type'] ?? '-').split(';')[0]
    entry.revalidated = response.headers()['x-action-revalidated'] ?? '-'
  }
  const onFailed = (request) => {
    const entry = actions.find((item) => item.request === request)
    if (entry) entry.status = 'failed(' + (request.failure()?.errorText ?? 'unknown') + ')'
  }
  const onPageError = (error) => pageErrors.push(String(error?.message ?? error).slice(0, 160))
  const onConsole = (message) => { if (message.type() === 'error') pageErrors.push(message.text().slice(0, 160)) }
  page.on('request', onRequest)
  page.on('response', onResponse)
  page.on('requestfailed', onFailed)
  page.on('pageerror', onPageError)
  page.on('console', onConsole)
  const stop = () => {
    page.off('request', onRequest)
    page.off('response', onResponse)
    page.off('requestfailed', onFailed)
    page.off('pageerror', onPageError)
    page.off('console', onConsole)
  }
  return {
    stop,
    async report() {
      stop()
      console.log('REALTIME_E2E_CONNECT_DIAG_ACTIONS=' + actions.length)
      for (const entry of actions) {
        console.log(`REALTIME_E2E_CONNECT_DIAG_ACTION status=${entry.status} ms=${entry.ms ?? '-'} type=${entry.type ?? '-'} revalidated=${entry.revalidated ?? '-'}`)
      }
      console.log('REALTIME_E2E_CONNECT_DIAG_PAGE_ERRORS=' + pageErrors.length)
      for (const text of pageErrors.slice(0, 5)) console.log('REALTIME_E2E_CONNECT_DIAG_PAGE_ERROR=' + JSON.stringify(text))
    },
  }
}

// Run 46296326633: the recipient's probe socket got feed.post_created, but "N new posts" never showed. Counts only:
// the page's sockets (how many got the hint), the Server Action POSTs to /home after the hint (the count check), the
// feed's article count before the post (an empty Recent feed has no "since"), and the tab's visibility.
// Run 46366630671: the count check ran 2 s after the hint and got a 200, yet no button showed; the count query is
// right on the real schema (feed-new-posts-count.integration.test.ts). Only two numbers are read from that Server
// Action: how old its "since" was when the hint arrived (negative: newer than the hint), and its ok/count answer.
// Nothing else from a request or response is kept or logged.
function newPostsSinceAgeSeconds(body, hintAt) {
  const since = /"since":"([0-9T:.+\-Z]{20,35})"/.exec(body ?? '')?.[1]
  const at = since ? Date.parse(since) : Number.NaN
  return Number.isFinite(at) ? Math.round((hintAt - at) / 1000) : null
}

function newPostsCountAnswer(text) {
  const match = /"ok":(true|false),"count":(\d{1,6})\b/.exec(text ?? '')
  return match ? { ok: match[1] === 'true', count: Number(match[2]) } : null
}

function watchNewPostsHint(page) {
  const sockets = []
  const actions = []
  let hintAt = null
  const onSocket = (socket) => {
    const entry = { hints: 0, closed: false }
    sockets.push(entry)
    socket.on('framereceived', (frame) => {
      try {
        if (JSON.parse(String(frame.payload))?.eventType !== 'feed.post_created') return
        entry.hints += 1
        hintAt ??= Date.now()
      } catch {}
    })
    socket.on('close', () => { entry.closed = true })
  }
  const onRequest = (request) => {
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/home' || hintAt === null) return
    actions.push({ request, status: 'no-response', ms: Date.now() - hintAt, sinceAgeS: newPostsSinceAgeSeconds(request.postData(), hintAt), answer: null })
  }
  const onResponse = (response) => {
    const entry = actions.find((item) => item.request === response.request())
    if (!entry) return
    entry.status = String(response.status())
    pendingAnswers.push(response.text().then((text) => { entry.answer = newPostsCountAnswer(text) }, () => {}))
  }
  const pendingAnswers = []
  page.on('websocket', onSocket)
  page.on('request', onRequest)
  page.on('response', onResponse)
  const stop = () => {
    page.off('websocket', onSocket)
    page.off('request', onRequest)
    page.off('response', onResponse)
  }
  let articlesBefore = null
  return {
    stop,
    async markBeforePost() {
      articlesBefore = await page.locator('article').count().catch(() => null)
    },
    async report() {
      stop()
      console.log('REALTIME_E2E_NEWPOSTS_DIAG_FEED_ARTICLES_BEFORE=' + articlesBefore)
      console.log('REALTIME_E2E_NEWPOSTS_DIAG_VISIBILITY=' + await page.evaluate(() => document.visibilityState).catch(() => 'unknown'))
      console.log('REALTIME_E2E_NEWPOSTS_DIAG_SOCKETS=' + sockets.length)
      for (const entry of sockets) console.log(`REALTIME_E2E_NEWPOSTS_DIAG_SOCKET hints=${entry.hints} closed=${entry.closed}`)
      console.log('REALTIME_E2E_NEWPOSTS_DIAG_ACTIONS_AFTER_HINT=' + actions.length)
      await Promise.all(pendingAnswers)
      for (const entry of actions) {
        console.log(`REALTIME_E2E_NEWPOSTS_DIAG_ACTION status=${entry.status} after_hint_ms=${entry.ms} since_age_s=${entry.sinceAgeS ?? '-'} ok=${entry.answer?.ok ?? '-'} count=${entry.answer?.count ?? '-'}`)
      }
      console.log('REALTIME_E2E_NEWPOSTS_DIAG_FEED_ARTICLES_NOW=' + await page.locator('article').count().catch(() => null))
      console.log('REALTIME_E2E_NEWPOSTS_DIAG_FEED_END_NOW=' + await page.locator('[data-testid="feed-end"]').isVisible().catch(() => null))
    },
  }
}

// Recent's one card for a reposted post: it holds the post's text and the "reposted" label over the original.
function repostedCard(page, postBody) {
  return page.locator('article').filter({ hasText: postBody }).filter({ has: page.getByText('reposted', { exact: true }) }).first()
}

// A card shows its comments in an open thread; desktop cards keep them behind the Comment button.
async function expectCommentOnCard(card, commentBody) {
  const comment = card.getByText(commentBody, { exact: true }).first()
  const shown = await comment.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false)
  if (!shown) await card.getByRole('button', { name: 'Comment', exact: true }).first().click()
  await expect(comment).toBeVisible({ timeout: 30_000 })
}

async function socialJourney() {
  const senderContext = await browser.newContext()
  const recipientContext = await browser.newContext()
  const senderPage = await senderContext.newPage()
  const recipientPage = await recipientContext.newPage()

  try {
    await signInCompleted(senderPage, users.sender)
    await signInCompleted(recipientPage, users.recipient)
    // Round ARCH broadcast fix (1201db39): a new post's or repost's hint reaches only the author's network, and a
    // like's or comment's only the post's author; a hint never re-renders the page. So the two members connect
    // first, the reader sees a new post through "N new posts", and the author sees a like or comment on a fresh page.
    await senderPage.goto(`${siteUrl}/people/rt-recipient-${runId}`, { waitUntil: 'domcontentloaded' })
    await openProbeSocket(senderPage, 'social_sender_connection')
    const recipientProfilePath = `/people/rt-recipient-${runId}`
    const connectDiagnostics = watchConnectAction(senderPage, recipientProfilePath)
    const connectAnswered = senderPage.waitForResponse(
      (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === recipientProfilePath,
      { timeout: 20_000 },
    ).catch(() => null)
    await senderPage.getByRole('button', { name: 'Connect', exact: true }).click()
    await expect(senderPage.getByText('Pending', { exact: true })).toBeVisible({ timeout: 20_000 })
    // A pending request can still be withdrawn: Cancel request sits in the profile's More menu. The footer also
    // has a "More" button (a disclosure, not a menu), so pick the one that opens the relationship menu.
    const relationshipMenu = senderPage.getByRole('button', { name: 'More', exact: true }).and(senderPage.locator('[aria-haspopup="menu"]'))
    const cancelRequest = senderPage.getByRole('menuitem', { name: 'Cancel request' })
    // Run 46290032798: the menu opened ~0.5 s after Connect showed Cancel request locked (the optimistic Pending waits
    // for the server's relationship). Then the Connect answer (200, revalidated) re-rendered the profile, the controls
    // remounted with the real request, and the open menu closed ("5 x disabled", then "not found"). So wait for the
    // answer first, and reopen the menu if the re-render closed it, as a member would. A lock that never lifts fails.
    await connectAnswered
    try {
      await expect(async () => {
        if (!(await cancelRequest.isVisible())) await relationshipMenu.click()
        await expect(cancelRequest).toBeEnabled({ timeout: 2_000 })
      }).toPass({ timeout: 20_000 })
    } catch (error) {
      // Runs 46234922161 and 46281082919: the item stayed disabled. Say why before failing: what the Connect
      // Server Action answered, and whether a reload (the server's own state) enables Cancel request.
      await connectDiagnostics.report()
      await senderPage.keyboard.press('Escape')
      await senderPage.reload({ waitUntil: 'domcontentloaded' })
      await relationshipMenu.click()
      const afterReload = await expect(senderPage.getByRole('menuitem', { name: 'Cancel request' })).toBeEnabled({ timeout: 20_000 }).then(() => true, () => false)
      console.log('REALTIME_E2E_CONNECT_DIAG_CANCEL_ENABLED_AFTER_RELOAD=' + afterReload)
      throw error
    }
    connectDiagnostics.stop()
    await senderPage.keyboard.press('Escape')

    await recipientPage.goto(`${siteUrl}/people/rt-sender-${runId}`, { waitUntil: 'domcontentloaded' })
    await openProbeSocket(recipientPage, 'social_recipient_connection')
    await recipientPage.getByRole('button', { name: 'Accept', exact: true }).click()
    const senderConnectionSignal = await waitForSignal(senderPage, 'social_sender_connection', 'connection.accepted')
    const recipientConnectionSignal = await waitForSignal(recipientPage, 'social_recipient_connection', 'connection.accepted')
    assertSocialSignalMetadataOnly(senderConnectionSignal, 'connection.accepted', 'network')
    assertSocialSignalMetadataOnly(recipientConnectionSignal, 'connection.accepted', 'network')
    // Connected members see Message where Connect, Pending or Accept was.
    await expect(recipientPage.getByRole('button', { name: 'Message', exact: true })).toBeVisible({ timeout: 30_000 })
    await senderPage.reload({ waitUntil: 'domcontentloaded' })
    await expect(senderPage.getByRole('button', { name: 'Message', exact: true })).toBeVisible({ timeout: 30_000 })
    console.log('REALTIME_E2E_CONNECTION_ACCEPTED_VERIFIED=true')
    await closeProbeSocket(recipientPage, 'social_recipient_connection')

    await openRecentHome(senderPage)
    const newPostsDiagnostics = watchNewPostsHint(recipientPage)
    await openRecentHome(recipientPage)
    const recipientTicket = await openProbeSocket(recipientPage, 'social_recipient')
    await newPostsDiagnostics.markBeforePost()

    await senderPage.getByRole('button', { name: 'Start a post' }).click()
    await senderPage.getByLabel('Post to Sea N Shore').fill(socialPostBody)
    await senderPage.getByRole('button', { name: 'Post Update', exact: true }).click()
    await expect(senderPage.getByRole('heading', { name: 'Create a post' })).toBeHidden({ timeout: 20_000 })
    await openRecentHome(senderPage)
    await expect(senderPage.locator('article').filter({ hasText: socialPostBody }).first()).toBeVisible({ timeout: 30_000 })
    const senderTicket = await openProbeSocket(senderPage, 'social_sender')
    assert.match(senderTicket.webSocketUrl, /^wss:/)
    assert.equal(senderTicket.webSocketUrl, recipientTicket.webSocketUrl)

    const createdSignal = await waitForSignal(recipientPage, 'social_recipient', 'feed.post_created')
    assertSocialSignalMetadataOnly(createdSignal, 'feed.post_created', 'feed', socialPostBody)
    try {
      await recipientPage.getByRole('button', { name: /^\d+ new posts?$/ }).click({ timeout: 30_000 })
    } catch (error) {
      // Say why before failing: which of the page's sockets got the hint, whether the count check ran, and whether
      // the post shows in Recent on a fresh load (the server's own answer).
      await newPostsDiagnostics.report()
      const alreadyShown = await recipientPage.locator('article').filter({ hasText: socialPostBody }).count().catch(() => -1)
      console.log('REALTIME_E2E_NEWPOSTS_DIAG_POST_ALREADY_IN_FEED=' + (alreadyShown > 0))
      await openRecentHome(recipientPage)
      const visibleAfterReload = await recipientPage.locator('article').filter({ hasText: socialPostBody }).first()
        .waitFor({ state: 'visible', timeout: 20_000 }).then(() => true, () => false)
      console.log('REALTIME_E2E_NEWPOSTS_DIAG_POST_VISIBLE_AFTER_RELOAD=' + visibleAfterReload)
      throw error
    }
    newPostsDiagnostics.stop()
    const recipientPost = recipientPage.locator('article').filter({ hasText: socialPostBody }).first()
    await expect(recipientPost).toBeVisible({ timeout: 30_000 })
    console.log('REALTIME_E2E_FEED_POST_CREATED_VERIFIED=true')

    await recipientPost.getByRole('button', { name: 'Like', exact: true }).click()
    const reactionAdded = await waitForSignal(senderPage, 'social_sender', 'feed.post_reaction_changed', 1)
    assertSocialSignalMetadataOnly(reactionAdded, 'feed.post_reaction_changed', 'feed', socialPostBody)
    await expectOnFreshHome(senderContext, socialPostBody, async (card) => {
      await expect(card.getByRole('button', { name: 'View 1 reaction' })).toBeVisible({ timeout: 30_000 })
    })

    await recipientPost.getByRole('button', { name: 'Like', exact: true }).click()
    const reactionRemoved = await waitForSignal(senderPage, 'social_sender', 'feed.post_reaction_changed', 2)
    assertSocialSignalMetadataOnly(reactionRemoved, 'feed.post_reaction_changed', 'feed', socialPostBody)
    await expectOnFreshHome(senderContext, socialPostBody, async (card) => {
      await expect(card.getByRole('button', { name: 'View 1 reaction' })).toHaveCount(0, { timeout: 30_000 })
    })
    console.log('REALTIME_E2E_FEED_REACTION_TOGGLE_VERIFIED=true')

    await recipientPost.getByRole('button', { name: 'Comment', exact: true }).click()
    await recipientPost.getByLabel('Add a comment').fill(socialCommentBody)
    await recipientPost.getByRole('button', { name: 'Comment', exact: true }).last().click()
    await expect(recipientPost.getByText(socialCommentBody, { exact: true })).toBeVisible({ timeout: 20_000 })
    const commentSignal = await waitForSignal(senderPage, 'social_sender', 'feed.post_comments_changed')
    assertSocialSignalMetadataOnly(commentSignal, 'feed.post_comments_changed', 'feed', socialCommentBody)
    await expectOnFreshHome(senderContext, socialPostBody, (card) => expectCommentOnCard(card, socialCommentBody))
    console.log('REALTIME_E2E_FEED_COMMENT_VERIFIED=true')

    // The action reads "Repost" on posts that can be reposted ("Share" only when reposting is not allowed);
    // its menu is portaled to the page body.
    await recipientPost.getByRole('button', { name: /^(Repost|Share)$/ }).click()
    await recipientPage.getByRole('menuitem', { name: 'Repost to feed' }).click()
    await expect(recipientPage.locator('article').getByRole('status').filter({ hasText: 'Reposted to your feed.' })).toBeVisible({ timeout: 20_000 })
    const repostSignal = await waitForSignal(senderPage, 'social_sender', 'feed.post_reposted')
    assertSocialSignalMetadataOnly(repostSignal, 'feed.post_reposted', 'feed', socialPostBody)
    // Run 46434034885: Recent collapses reposts of the same content into one card (Round G), the newest: the repost,
    // which shows "reposted" over the original. So the author sees one card with the post, marked reposted, not two.
    const senderCheck = await senderContext.newPage()
    try {
      await openRecentHome(senderCheck)
      await expect(repostedCard(senderCheck, socialPostBody)).toBeVisible({ timeout: 30_000 })
    } finally {
      await senderCheck.close()
    }
    console.log('REALTIME_E2E_FEED_REPOST_VERIFIED=true')

    await closeProbeSocket(senderPage, 'social_sender')
    await closeProbeSocket(recipientPage, 'social_recipient')

    // A fresh Recent shows the repost (the collapsed card); the comment lives on the original, behind "View original post".
    await openRecentHome(recipientPage)
    const collapsed = repostedCard(recipientPage, socialPostBody)
    await expect(collapsed).toBeVisible({ timeout: 20_000 })
    await collapsed.getByRole('link', { name: 'View original post' }).click()
    await expect(recipientPage).toHaveURL(/\/posts\/[0-9a-f-]{36}$/, { timeout: 20_000 })
    await expectCommentOnCard(recipientPage.locator('article').filter({ hasText: socialPostBody }).first(), socialCommentBody)
    console.log('REALTIME_E2E_SOCIAL_RECONNECT_CONVERGENCE_VERIFIED=true')
    console.log('REALTIME_E2E_SOCIAL_BROWSER_VERIFIED=true')
  } finally {
    await senderContext.close()
    await recipientContext.close()
  }
}

// Run 46454593184: on /messages the conversation list beside the thread previews the newest message with the same
// text (the recipient's without "You: "), so a page-wide getByText matched two elements. Message text is checked in
// the open thread's bubbles; the compact dock shows its list or a chat, never both, so its checks stay page-wide.
function threadMessage(page, text) {
  return page.locator('[data-testid^="message-bubble-"]').getByText(text, { exact: true })
}

async function realtimeJourney() {
  const senderContext = await browser.newContext()
  const recipientContext = await browser.newContext()
  const anonymousContext = await browser.newContext()
  const senderPage = await senderContext.newPage()
  const recipientPage = await recipientContext.newPage()
  const anonymousPage = await anonymousContext.newPage()

  try {
    const unauthenticated = await anonymousPage.request.post(`${siteUrl}/api/realtime/ticket`)
    assert.equal(unauthenticated.status(), 401)
    console.log('REALTIME_E2E_UNAUTHENTICATED_TICKET_REJECTED=true')

    await signInCompleted(senderPage, users.sender)
    await signInCompleted(recipientPage, users.recipient)
    await senderPage.goto(`${siteUrl}/messages/${conversationId}`, { waitUntil: 'domcontentloaded' })
    await recipientPage.goto(`${siteUrl}/messages`, { waitUntil: 'domcontentloaded' })
    await expect(senderPage.getByLabel('Write a message')).toBeVisible()
    await expect(recipientPage.getByRole('heading', { name: 'Messages' })).toBeVisible()

    const senderTicket = await openProbeSocket(senderPage, 'sender')
    const recipientTicket = await openProbeSocket(recipientPage, 'recipient')
    assert.match(senderTicket.webSocketUrl, /^wss:/)
    assert.equal(senderTicket.webSocketUrl, recipientTicket.webSocketUrl)

    const malformedRejected = await anonymousPage.evaluate(async (webSocketUrl) => {
      const url = new URL(webSocketUrl)
      url.searchParams.set('ticket', 'malformed-ticket')
      return await new Promise((resolve) => {
        const socket = new WebSocket(url.toString())
        const timer = setTimeout(() => { try { socket.close() } catch {}; resolve(false) }, 10_000)
        socket.onopen = () => { clearTimeout(timer); socket.close(); resolve(false) }
        socket.onerror = () => {}
        socket.onclose = () => { clearTimeout(timer); resolve(true) }
      })
    }, senderTicket.webSocketUrl)
    assert.equal(malformedRejected, true)
    console.log('REALTIME_E2E_MALFORMED_TICKET_REJECTED=true')

    const unreadBurstTwoBody = `${messageBody} unread burst 2`
    const unreadBurstThreeBody = `${messageBody} unread burst 3`
    for (const body of [messageBody, unreadBurstTwoBody, unreadBurstThreeBody]) {
      await senderPage.getByLabel('Write a message').fill(body)
      await senderPage.getByRole('button', { name: 'Send message' }).click()
      await expect(threadMessage(senderPage, body)).toBeVisible({ timeout: 20_000 })
    }

    await recipientPage.waitForFunction(({ conversationId }) => {
      const signals = globalThis.__realtime_recipient_signals ?? []
      return signals.filter((signal) => signal?.eventType === 'message.created' && signal?.payload?.conversationId === conversationId).length >= 3
    }, { conversationId }, { timeout: 30_000 })
    const messageSignal = await recipientPage.evaluate(({ conversationId }) => {
      return (globalThis.__realtime_recipient_signals ?? []).find((signal) => signal?.eventType === 'message.created' && signal?.payload?.conversationId === conversationId)
    }, { conversationId })
    assert.ok(messageSignal)
    assert.equal('body' in (messageSignal.payload ?? {}), false)
    assert.equal(JSON.stringify(messageSignal).includes(messageBody), false)
    console.log('REALTIME_E2E_MESSAGE_CREATED_SIGNAL_VERIFIED=true')

    await recipientPage.bringToFront()
    await expect(recipientPage.locator('[aria-label="1 unread message"]:visible')).toBeVisible({ timeout: 30_000 })
    await expect(recipientPage.getByLabel(`Unread conversation with ${users.sender.fullName}`)).toBeVisible({ timeout: 30_000 })

    console.log('REALTIME_E2E_UNREAD_CONVERSATION_BADGE_VERIFIED=true')

    await recipientPage.getByRole('link', { name: `Open conversation with ${users.sender.fullName}` }).click()
    await recipientPage.waitForURL((url) => url.pathname === `/messages/${conversationId}`, { timeout: 20_000 })
    await expect(threadMessage(recipientPage, messageBody)).toBeVisible({ timeout: 30_000 })
    await expect(threadMessage(recipientPage, unreadBurstTwoBody)).toBeVisible({ timeout: 30_000 })
    await expect(threadMessage(recipientPage, unreadBurstThreeBody)).toBeVisible({ timeout: 30_000 })
    await expect(recipientPage.locator('[aria-label="1 unread message"]:visible')).toHaveCount(0, { timeout: 30_000 })
    await expect(recipientPage.getByLabel(`Unread conversation with ${users.sender.fullName}`)).toHaveCount(0, { timeout: 30_000 })

    await senderPage.waitForFunction(({ conversationId }) => {
      const signals = globalThis.__realtime_sender_signals ?? []
      return signals.some((signal) => signal?.eventType === 'conversation.read_cursor_advanced' && signal?.payload?.conversationId === conversationId)
    }, { conversationId }, { timeout: 30_000 })
    console.log('REALTIME_E2E_READ_CURSOR_SIGNAL_VERIFIED=true')
    console.log('REALTIME_E2E_UNREAD_BADGE_CLEARED=true')
    console.log('REALTIME_E2E_LIVE_INBOX_NO_RELOAD_VERIFIED=true')

    // Owner, 26 Dec 2026 (#897): typing reaches the other side live, and a ping now gets {"pong":true} back.
    await senderPage.getByLabel('Write a message').fill(`${messageBody} typing`)
    await recipientPage.waitForFunction(({ conversationId }) => {
      const signals = globalThis.__realtime_recipient_signals ?? []
      return signals.some((signal) => signal?.eventType === 'conversation.typing' && signal?.payload?.conversationId === conversationId && signal?.payload?.isTyping === true)
    }, { conversationId }, { timeout: 30_000 })
    const typingSignal = await recipientPage.evaluate(({ conversationId }) => {
      return (globalThis.__realtime_recipient_signals ?? []).find((signal) => signal?.eventType === 'conversation.typing' && signal?.payload?.conversationId === conversationId)
    }, { conversationId })
    assert.equal(JSON.stringify(typingSignal).includes(messageBody), false)
    await senderPage.getByLabel('Write a message').fill('')
    console.log('REALTIME_E2E_TYPING_SIGNAL_VERIFIED=true')

    const pongCount = () => senderPage.evaluate(() => (globalThis.__realtime_sender_signals ?? []).filter((item) => item?.pong === true && Object.keys(item).length === 1).length)
    const pongsBefore = await pongCount()
    await senderPage.evaluate(() => globalThis.__realtime_sender_socket.send('{"action":"ping"}'))
    await senderPage.waitForFunction((before) => (globalThis.__realtime_sender_signals ?? []).filter((item) => item?.pong === true && Object.keys(item).length === 1).length > before, pongsBefore, { timeout: 15_000 })
    console.log('REALTIME_E2E_PING_ANSWERED=true')

    const followUpBody = `${messageBody} live follow-up`
    await senderPage.getByLabel('Write a message').fill(followUpBody)
    await senderPage.getByRole('button', { name: 'Send message' }).click()
    await expect(threadMessage(senderPage, followUpBody)).toBeVisible({ timeout: 20_000 })
    await expect(threadMessage(recipientPage, followUpBody)).toBeVisible({ timeout: 30_000 })
    await senderPage.waitForFunction(({ conversationId }) => {
      const signals = globalThis.__realtime_sender_signals ?? []
      return signals.filter((signal) => signal?.eventType === 'conversation.read_cursor_advanced' && signal?.payload?.conversationId === conversationId).length >= 2
    }, { conversationId }, { timeout: 30_000 })
    console.log('REALTIME_E2E_ACTIVE_THREAD_NO_RELOAD_VERIFIED=true')

    const editOriginalBody = `${messageBody} edit original`
    const editFinalBody = `${messageBody} edited final`
    await senderPage.getByLabel('Write a message').fill(editOriginalBody)
    await senderPage.getByRole('button', { name: 'Send message' }).click()
    await expect(threadMessage(senderPage, editOriginalBody)).toBeVisible({ timeout: 20_000 })
    await expect(threadMessage(recipientPage, editOriginalBody)).toBeVisible({ timeout: 30_000 })

    const editMoreButtons = senderPage.getByRole('button', { name: 'More actions for your message', exact: true })
    await editMoreButtons.last().click({ force: true })
    await senderPage.getByRole('button', { name: 'Edit message' }).click()
    const editBox = senderPage.getByRole('textbox', { name: 'Edit message text' })
    await expect(editBox).toHaveValue(editOriginalBody)
    await editBox.fill(editFinalBody)
    await senderPage.getByRole('button', { name: 'Save edit' }).click()
    await expect(threadMessage(senderPage, editFinalBody)).toBeVisible({ timeout: 20_000 })
    await expect(threadMessage(senderPage, editOriginalBody)).toHaveCount(0, { timeout: 20_000 })
    await expect(senderPage.getByText('Edited', { exact: true }).last()).toBeVisible({ timeout: 20_000 })
    await expect(threadMessage(recipientPage, editFinalBody)).toBeVisible({ timeout: 30_000 })
    await expect(threadMessage(recipientPage, editOriginalBody)).toHaveCount(0, { timeout: 30_000 })
    console.log('REALTIME_E2E_EDIT_VERIFIED=true')

    const richReplyBody = `${messageBody} rich reply`
    const richPhotoName = `bridge-${runId}.png`
    // Photos are re-encoded in the browser to WebP before upload (Round P3), so the photo arrives under that name.
    const richPhotoSentName = `bridge-${runId}.webp`
    const richFileName = `certificate-${runId}.txt`

    await senderPage.getByRole('button', { name: 'Add emoji' }).click()
    await senderPage.getByRole('button', { name: 'Insert 🫡' }).click()
    await expect(senderPage.getByLabel('Write a message')).toHaveValue('🫡')
    await senderPage.getByRole('button', { name: 'Send message' }).click()
    await expect(recipientPage.getByText('🫡', { exact: true }).last()).toBeVisible({ timeout: 30_000 })
    console.log('REALTIME_E2E_EMOJI_MESSAGE_VERIFIED=true')

    const recipientReplyButtons = recipientPage.getByRole('button', { name: `Reply to ${users.sender.fullName}'s message`, exact: true })
    await recipientReplyButtons.last().click({ force: true })
    await expect(recipientPage.getByText('Replying to message', { exact: true })).toBeVisible()
    await recipientPage.getByLabel('Write a message').fill(richReplyBody)
    await recipientPage.getByRole('button', { name: 'Send message' }).click()
    await expect(threadMessage(senderPage, richReplyBody)).toBeVisible({ timeout: 30_000 })
    await expect(senderPage.getByText('Reply', { exact: true }).last()).toBeVisible({ timeout: 30_000 })
    console.log('REALTIME_E2E_REPLY_VERIFIED=true')

    const senderFileInput = senderPage.locator('input[type="file"]')
    const onePixelPng = Buffer.from(
      // Run 46468723261: the old fixture's image data failed its CRC and zlib check, so the browser could not decode
      // it; since Round P3 every photo is decoded and re-encoded before upload. This one is a valid 1x1 RGB PNG.
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQz+8HAAHOAR7AQOwLAAAAAElFTkSuQmCC',
      'base64',
    )
    await senderFileInput.setInputFiles({
      name: richPhotoName,
      mimeType: 'image/png',
      buffer: onePixelPng,
    })
    await expectAttachmentReady(senderPage, 'photo')
    await senderPage.getByRole('button', { name: 'Send message' }).click()
    await expect(recipientPage.getByRole('img', { name: richPhotoSentName })).toBeVisible({ timeout: 30_000 })
    console.log('REALTIME_E2E_PHOTO_ATTACHMENT_VERIFIED=true')

    await senderFileInput.setInputFiles({
      name: richFileName,
      mimeType: 'text/plain',
      buffer: Buffer.from('Sea N Shore Realtime E2E attachment\n', 'utf8'),
    })
    await expectAttachmentReady(senderPage, 'file')
    await senderPage.getByRole('button', { name: 'Send message' }).click()
    await expect(threadMessage(recipientPage, richFileName)).toBeVisible({ timeout: 30_000 })
    console.log('REALTIME_E2E_FILE_ATTACHMENT_VERIFIED=true')

    const recipientReactionButtons = recipientPage.getByRole('button', { name: `React to ${users.sender.fullName}'s message`, exact: true })
    await recipientReactionButtons.last().click({ force: true })
    await recipientPage.getByRole('button', { name: 'More reaction emojis' }).click()
    await recipientPage.getByLabel('Custom emoji reaction').fill('🧭')
    await recipientPage.getByRole('button', { name: 'Use custom emoji' }).click()
    await recipientPage.waitForFunction(({ conversationId }) => {
      const signals = globalThis.__realtime_recipient_signals ?? []
      return signals.some((signal) => signal?.eventType === 'message.updated' && signal?.payload?.conversationId === conversationId)
    }, { conversationId }, { timeout: 30_000 })
    await expect(senderPage.getByRole('button', { name: '🧭 1 reaction' })).toBeVisible({ timeout: 30_000 })
    console.log('REALTIME_E2E_CUSTOM_REACTION_VERIFIED=true')

    const senderMoreButtons = senderPage.getByRole('button', { name: 'More actions for your message', exact: true })
    await senderMoreButtons.last().click({ force: true })
    await senderPage.getByRole('button', { name: 'Unsend message' }).click()
    await recipientPage.waitForFunction(({ conversationId }) => {
      const signals = globalThis.__realtime_recipient_signals ?? []
      return signals.filter((signal) => signal?.eventType === 'message.updated' && signal?.payload?.conversationId === conversationId).length >= 2
    }, { conversationId }, { timeout: 30_000 })
    await expect(senderPage.getByText(richFileName, { exact: true })).toHaveCount(0, { timeout: 30_000 })
    await expect(recipientPage.getByText(richFileName, { exact: true })).toHaveCount(0, { timeout: 30_000 })
    console.log('REALTIME_E2E_UNSEND_VERIFIED=true')

    const senderReadCursorCountBeforeDock = await senderPage.evaluate(({ conversationId }) => {
      const signals = globalThis.__realtime_sender_signals ?? []
      return signals.filter((signal) => (
        signal?.eventType === 'conversation.read_cursor_advanced'
        && signal?.payload?.conversationId === conversationId
      )).length
    }, { conversationId })
    const dockFollowUpBody = `${messageBody} compact dock follow-up`

    await recipientPage.goto(`${siteUrl}/home`, { waitUntil: 'domcontentloaded' })
    await expect(recipientPage.getByRole('button', { name: 'Open messaging dock' })).toBeVisible({ timeout: 20_000 })

    await senderPage.getByLabel('Write a message').fill(dockFollowUpBody)
    await senderPage.getByRole('button', { name: 'Send message' }).click()
    await expect(threadMessage(senderPage, dockFollowUpBody)).toBeVisible({ timeout: 20_000 })
    await expect(recipientPage.locator('[aria-label="1 unread message"]:visible')).toBeVisible({ timeout: 30_000 })

    await recipientPage.getByRole('button', { name: 'Open messaging dock' }).click()
    await recipientPage.getByRole('button', { name: `Open compact chat with ${users.sender.fullName}` }).click()
    await expect(recipientPage.getByText(dockFollowUpBody, { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect(recipientPage.locator('[aria-label="1 unread message"]:visible')).toHaveCount(0, { timeout: 30_000 })
    await senderPage.waitForFunction(({ conversationId, minimumCount }) => {
      const signals = globalThis.__realtime_sender_signals ?? []
      return signals.filter((signal) => (
        signal?.eventType === 'conversation.read_cursor_advanced'
        && signal?.payload?.conversationId === conversationId
      )).length > minimumCount
    }, { conversationId, minimumCount: senderReadCursorCountBeforeDock }, { timeout: 30_000 })
    console.log('REALTIME_E2E_MESSAGING_DOCK_READ_SYNC_VERIFIED=true')

    await senderPage.evaluate((injectedBody) => {
      const socket = globalThis.__realtime_sender_socket
      if (!socket || socket.readyState !== WebSocket.OPEN) throw new Error('probe_socket_not_open')
      socket.send(JSON.stringify({ action: 'send-message', body: injectedBody }))
    }, injectedBody)
    await new Promise((resolve) => setTimeout(resolve, 1500))

    await closeProbeSocket(senderPage, 'sender')
    await closeProbeSocket(recipientPage, 'recipient')

    await recipientPage.goto(`${siteUrl}/messages/${conversationId}`, { waitUntil: 'domcontentloaded' })
    await expect(threadMessage(recipientPage, messageBody)).toBeVisible({ timeout: 20_000 })
    console.log('REALTIME_E2E_CANONICAL_FALLBACK_VERIFIED=true')
  } catch (error) {
    try {
      const browserState = await recipientPage.evaluate(async () => {
        const response = await fetch('/api/realtime/messaging-state', {
          method: 'GET',
          cache: 'no-store',
        })
        const payload = response.ok ? await response.json() : {}
        const unreadBadges = Array.from(document.querySelectorAll('[aria-label$="unread message"], [aria-label$="unread messages"]')).filter((element) => {
          const style = getComputedStyle(element)
          return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0
        }).length
        return {
          messagingStateStatus: response.status,
          unreadCount: typeof payload.unreadCount === 'number' ? payload.unreadCount : -1,
          unreadBadges,
          visibility: document.visibilityState,
          pathname: location.pathname,
        }
      })
      console.log(`REALTIME_E2E_BROWSER_MESSAGING_STATE_STATUS=${browserState.messagingStateStatus}`)
      console.log(`REALTIME_E2E_BROWSER_UNREAD_COUNT=${browserState.unreadCount}`)
      console.log(`REALTIME_E2E_BROWSER_UNREAD_BADGES=${browserState.unreadBadges}`)
      console.log(`REALTIME_E2E_BROWSER_VISIBILITY=${browserState.visibility}`)
      console.log(`REALTIME_E2E_BROWSER_PATHNAME=${browserState.pathname}`)
    } catch {
      console.error('REALTIME_E2E_BROWSER_READ_DIAGNOSTIC_FAILED=true')
    }

    const diagnostic = spawnSync(
      process.execPath,
      ['scripts/aws/realtime-e2e-ssm.mjs', 'diagnose-message'],
      {
        stdio: 'inherit',
        env: process.env,
      },
    )
    if (diagnostic.status !== 0) {
      console.error('REALTIME_E2E_MESSAGE_DIAGNOSTIC_FAILED=true')
    }
    throw error
  } finally {
    await senderContext.close()
    await recipientContext.close()
    await anonymousContext.close()
  }
}

try {
  if (phase === 'signup') {
    await signUp(users.sender)
    await signUp(users.recipient)
    console.log('REALTIME_E2E_SIGNUP_VERIFIED=true')
  } else if (phase === 'onboarding') {
    await completeProfessional(users.sender, 'sender')
    await completeProfessional(users.recipient, 'recipient')
    console.log('REALTIME_E2E_ONBOARDING_VERIFIED=true')
  } else if (phase === 'connect-probe') {
    await connectProbeJourney()
  } else if (phase === 'social') {
    await socialJourney()
  } else if (phase === 'realtime') {
    await realtimeJourney()
    console.log('REALTIME_E2E_BROWSER_VERIFIED=true')
  }
  assertStayedOnSite()
} finally {
  await browser.close()
}
