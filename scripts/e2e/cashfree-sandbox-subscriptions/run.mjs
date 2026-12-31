// Cashfree SANDBOX subscriptions: what first charge date does Cashfree schedule? (owner-approved 31 Dec: sandbox
// only, no AWS, no deploy, no live keys). Started only by .github/workflows/cashfree-sandbox-subscriptions.yml.
//
//   MODE=create    create the yearly test plan and, per method (card, UPI, eNACH), tests 1-4; approve tests 1-3
//                  through Cashfree's hosted sandbox page at once; leave test 4 unapproved (approve it later).
//   MODE=approve   approve the given sandbox subscriptions now (test 4: after its first charge date has passed).
//   MODE=read      read the given sandbox subscriptions and their payments.
//   MODE=simulate  mark each PENDING charge of the given sandbox subscriptions SUCCESS (POST /pg/simulate), read back.
//
// Only https://sandbox.cashfree.com/pg is called (lib.mjs sandboxUrl), only with CASHFREE_TEST_CLIENT_ID / _SECRET,
// and only our own ids (sbxfcd-<run>-<method>-t<test>). The log carries ids, statuses, dates and amounts only.
import { createServer } from 'node:http'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import {
  API_VERSION, METHODS, PLAN_BODY, PRODUCTION_HOSTS, SANDBOX_BANK, SANDBOX_CARD, SANDBOX_OTP, SANDBOX_UPI, TESTS,
  cashfreeTime, createBody, firstChargeFor, isProfileInactive, istLabel, lateApprovalCandidates, parseId, parseIds, parseList, paymentsLine, pickPayments, pickSubscription,
  sandboxUrl, subscriptionId, summaryTable,
} from './lib.mjs'

const RESULTS_DIR = '/tmp/cashfree-sandbox-subscriptions'
const PORT = 8787
const ORIGIN = `http://127.0.0.1:${PORT}`
const APPROVAL_TIMEOUT_MS = 6 * 60_000

const clientId = process.env.CASHFREE_TEST_CLIENT_ID ?? ''
const clientSecret = process.env.CASHFREE_TEST_CLIENT_SECRET ?? ''

function fail(message) {
  console.error(message)
  process.exit(1)
}

/** One Cashfree sandbox call. Returns the HTTP status and body; never logs headers or keys. */
async function cf(method, path, body, idempotencyKey) {
  let response
  try {
    response = await fetch(sandboxUrl(path), {
      method,
      headers: {
        Accept: 'application/json',
        'x-api-version': API_VERSION,
        'x-client-id': clientId,
        'x-client-secret': clientSecret,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(idempotencyKey ? { 'x-idempotency-key': idempotencyKey } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
  } catch (error) {
    return { ok: false, status: 0, body: null, error: error instanceof Error ? error.name : 'error' }
  }
  let json = null
  try { json = await response.json() } catch { json = null }
  return { ok: response.ok, status: response.status, body: json }
}

/** Cashfree's own error fields only (code and message), short. */
function refusal(res) {
  const b = res.body && typeof res.body === 'object' ? res.body : {}
  return `HTTP ${res.status}${b.code ? ` ${String(b.code).slice(0, 60)}` : ''}${b.message ? `: ${String(b.message).slice(0, 160)}` : ''}${res.error ? ` ${res.error}` : ''}`
}

const short = (id) => id.replace(/^sbxfcd-/, '')

async function readSubscription(id) {
  const res = await cf('GET', `/subscriptions/${encodeURIComponent(id)}`)
  return res.ok ? { ok: true, subscription: pickSubscription(res.body), session: typeof res.body?.subscription_session_id === 'string' ? res.body.subscription_session_id : null } : { ok: false, error: refusal(res) }
}

async function readPayments(id) {
  const res = await cf('GET', `/subscriptions/${encodeURIComponent(id)}/payments`)
  return res.ok ? pickPayments(res.body) : null
}

let inlinePlan = false
let profileInactive = null

async function ensurePlan() {
  const res = await cf('POST', '/plans', PLAN_BODY, PLAN_BODY.plan_id)
  if (res.ok) return 'created'
  if (res.status === 409 || /already exist/i.test(String(res.body?.message ?? ''))) return 'exists'
  // 31 Dec: the sandbox account answered "Profile is inactive." (Subscriptions not switched on). Each subscription is
  // still tried with the plan inline, so the table shows whether the create itself is refused too.
  if (isProfileInactive(res.body)) { inlinePlan = true; profileInactive = `POST /plans: ${refusal(res)}`; return 'refused (profile inactive); plan sent inline' }
  fail(`The sandbox plan could not be created (${refusal(res)}). Stopping.`)
}

// ---------------------------------------------------------------------------------------------------------------
// The hosted approval page: a local launcher loads Cashfree's JS SDK in sandbox mode and opens the subscription
// checkout in the same tab (as the app does when a new tab is blocked). Cashfree returns to /return.

function startServer() {
  const launcher = `<!doctype html><html><head><meta charset="utf-8"><title>Sandbox auto-pay approval</title>
<script src="https://sdk.cashfree.com/js/v3/cashfree.js"></script></head><body><p id="state">loading</p><script>
const session = decodeURIComponent(location.hash.slice(1));
const state = document.getElementById('state');
try {
  Cashfree({ mode: 'sandbox' }).subscriptionsCheckout({ subsSessionId: session, redirectTarget: '_self' })
    .then((r) => { state.textContent = r && r.error ? 'error: ' + (r.error.message || 'unknown') : 'redirecting'; })
    .catch((e) => { state.textContent = 'error: ' + (e && e.message || 'failed'); });
} catch (e) { state.textContent = 'error: ' + (e && e.message || 'sdk'); }
</script></body></html>`
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', ORIGIN).pathname
    if (path === '/launch') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(launcher); return }
    if (path === '/return') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<!doctype html><title>Returned</title><p id="returned">returned</p>'); return }
    res.writeHead(404); res.end()
  })
  return new Promise((resolve) => server.listen(PORT, '127.0.0.1', () => resolve(server)))
}

const SUBMIT_BUTTON = /^(proceed to pay|verify and pay|pay now|pay|pay ₹ ?[\d,.]+|verify|continue|proceed|authori[sz]e|authori[sz]e (now|₹ ?[\d,.]+)|set ?up auto ?pay|approve|confirm|submit|next)$/i
const OTP_SUBMIT_BUTTON = /^(submit|verify|confirm|continue|submit otp|verify otp)$/i
const SKIP_SAVING_CARD_BUTTON = /^pay without saving the card$/i
const ACTION = { timeout: 10_000 }

async function visible(locator) {
  try { return await locator.first().isVisible() } catch { return false }
}

async function fillIfEmpty(locator, value) {
  const field = locator.first()
  if (!(await field.isVisible().catch(() => false))) return false
  if ((await field.inputValue(ACTION).catch(() => '')).trim() !== '') return false
  await field.fill(value, ACTION).catch(() => {})
  return true
}

/** Drives Cashfree's sandbox approval screens for one method until `done()` says Cashfree recorded the approval. */
async function driveApproval(page, method, label, done) {
  const deadline = Date.now() + APPROVAL_TIMEOUT_MS
  const last = new Map()
  const clickOnce = async (key, locator, gapMs = 15_000) => {
    if (Date.now() - (last.get(key) ?? 0) < gapMs) return false
    if (!(await visible(locator))) return false
    last.set(key, Date.now())
    console.log(`SANDBOX_STEP id=${label} screen=${key}`)
    await locator.first().click(ACTION).catch(() => {})
    return true
  }
  const submit = (scope, name = SUBMIT_BUTTON) => scope.getByRole('button', { name }).and(scope.locator(':enabled'))
  const reported = new Set()
  let shots = 0
  const report = async (scope) => {
    const info = await scope.evaluate(() => {
      const shown = (el) => el.offsetParent !== null
      const clean = (s) => (s || '').trim().replace(/\s+/g, ' ').slice(0, 40)
      return {
        buttons: [...document.querySelectorAll('button, [role="button"]')].filter(shown).map((el) => clean(el.getAttribute('aria-label') || el.textContent)).filter(Boolean).slice(0, 15),
        inputs: [...document.querySelectorAll('input, select, textarea')].filter(shown).map((el) => clean([el.tagName.toLowerCase(), el.getAttribute('type'), el.getAttribute('name') || el.id, el.getAttribute('placeholder') || el.getAttribute('aria-label')].filter(Boolean).join(':'))).slice(0, 15),
        // The page's own words, with any e-mail address or phone number masked (the details are fake anyway).
        text: (document.body?.innerText || '').trim().replace(/\s+/g, ' ').replace(/\S+@\S+/g, '<email>').replace(/\+?\d[\d -]{8,}\d/g, '<number>').slice(0, 300),
      }
    }).catch(() => null)
    if (!info) return
    // Long path segments are Cashfree session tokens: keep them out of the log.
    const path = new URL(scope.url()).pathname.split('/').map((part) => (part.length > 24 ? '…' : part)).join('/')
    const line = `url=${path} buttons=${JSON.stringify(info.buttons)} inputs=${JSON.stringify(info.inputs)}`
    if (reported.has(line)) return
    reported.add(line)
    console.log(`SANDBOX_SCREEN id=${label} ${line} text=${JSON.stringify(info.text)}`)
    if (shots < 8) await page.screenshot({ path: `${RESULTS_DIR}/${label}-screen-${++shots}.png`, fullPage: true }).catch(() => {})
  }

  while (Date.now() < deadline) {
    const outcome = await done()
    if (outcome) return outcome
    const launcherState = await page.locator('#state').textContent({ timeout: 1_000 }).catch(() => null)
    if (launcherState?.startsWith('error:')) return { approval: `checkout did not open: ${launcherState.slice(0, 160)}` }
    const scopes = [...page.context().pages().filter((p) => /cashfree\.com/.test(p.url())), ...page.frames().filter((f) => /cashfree\.com/.test(f.url()) && f !== page.mainFrame())]
    if (/cashfree\.com/.test(page.url()) && !scopes.includes(page)) scopes.unshift(page)
    for (const scope of scopes) {
      const skipSaving = scope.getByRole('button', { name: SKIP_SAVING_CARD_BUTTON })
      if (await visible(skipSaving)) { await clickOnce('save-card-prompt', skipSaving); continue }
      // Cashfree's sandbox bank simulator: OTP 111000, choose SUCCESS (a <div data-status>), then Submit.
      const simulatorSuccess = scope.locator('#status-container [data-status="SUCCESS"]')
      if (await visible(simulatorSuccess)) {
        await fillIfEmpty(scope.locator('#basic-otp'), SANDBOX_OTP)
        await clickOnce('simulator-status', simulatorSuccess)
        await clickOnce('simulator-submit', scope.locator('button:enabled', { hasText: /Submit\s*$/ }))
        continue
      }
      const success = scope.getByRole('button', { name: /^(success|simulate success)$/i })
      if (await visible(success)) { await clickOnce('simulator', success); continue }

      if (method === 'upi') {
        const upiId = scope.locator('input[placeholder*="UPI" i], input[name*="vpa" i], input[placeholder*="@"]')
        if (await visible(upiId)) {
          await fillIfEmpty(upiId, SANDBOX_UPI)
          await clickOnce('upi', submit(scope))
          continue
        }
      }
      if (method === 'card') {
        const cardNumber = scope.locator('input#cardNumber, input[autocomplete="cc-number"], input[placeholder*="card number" i], input[name*="cardnumber" i]')
        if (await visible(cardNumber)) {
          await fillIfEmpty(cardNumber, SANDBOX_CARD.number)
          await fillIfEmpty(scope.locator('input#validThrough, input[autocomplete="cc-exp"], input[placeholder*="MM" i]'), SANDBOX_CARD.expiry)
          await fillIfEmpty(scope.locator('input#cvv, input[autocomplete="cc-csc"], input[placeholder*="CVV" i]'), SANDBOX_CARD.cvv)
          await fillIfEmpty(scope.locator('input#cardHolderName, input[autocomplete="cc-name"], input[placeholder*="holder" i], input[placeholder*="name on card" i]'), SANDBOX_CARD.name)
          await clickOnce('card', submit(scope))
          continue
        }
      }
      if (method === 'enach') {
        // eNACH (bank account): Cashfree's test account and TEST Bank, authorised by net banking.
        const accountNumber = scope.locator('input[name*="accountnumber" i], input[name*="account_number" i], input[placeholder*="account number" i], input[aria-label*="account number" i]')
        const ifsc = scope.locator('input[name*="ifsc" i], input[placeholder*="IFSC" i]')
        const bankSearch = scope.locator('input[placeholder*="search" i][placeholder*="bank" i], input[name*="bank" i]:not([name*="account" i])')
        let filled = false
        if (await visible(accountNumber)) {
          for (let i = 0; i < Math.min(2, await accountNumber.count()); i += 1) filled = (await fillIfEmpty(accountNumber.nth(i), SANDBOX_BANK.accountNumber)) || filled
        }
        if (await visible(ifsc)) filled = (await fillIfEmpty(ifsc, SANDBOX_BANK.ifsc)) || filled
        await fillIfEmpty(scope.locator('input[name*="holder" i], input[placeholder*="holder" i], input[placeholder*="name as" i]'), SANDBOX_BANK.holder)
        const accountType = scope.locator('select').filter({ has: scope.locator('option', { hasText: /savings/i }) })
        if (await visible(accountType)) await accountType.first().selectOption({ label: (await accountType.first().locator('option', { hasText: /savings/i }).first().textContent())?.trim() ?? 'Savings' }, ACTION).catch(() => {})
        const savings = scope.getByText(/^savings( account)?$/i)
        if (await visible(savings)) await clickOnce('enach-savings', savings, 30_000)
        const netBanking = scope.getByText(/^(net ?banking|internet banking)$/i)
        if (await visible(netBanking)) await clickOnce('enach-netbanking', netBanking, 30_000)
        // The bank: Cashfree's TEST Bank when the list has it, else State Bank of India (a sandbox mandate goes to
        // Cashfree's simulator whichever bank is chosen).
        const testBank = scope.getByText(/^(test bank|state bank of india)$/i)
        if (await visible(bankSearch)) {
          const typed = (await bankSearch.first().inputValue(ACTION).catch(() => '')).trim()
          if (!typed) { await bankSearch.first().fill('TEST', ACTION).catch(() => {}); last.set('bank-typed', Date.now()) }
          else if (/^test$/i.test(typed) && !(await visible(testBank)) && Date.now() - (last.get('bank-typed') ?? 0) > 6_000) await bankSearch.first().fill('State Bank', ACTION).catch(() => {})
        }
        if (await visible(testBank)) await clickOnce('enach-bank', testBank, 30_000)
        const bankSelect = scope.locator('select').filter({ has: scope.locator('option', { hasText: /test bank|state bank of india/i }) })
        if (await visible(bankSelect)) {
          const option = bankSelect.first().locator('option', { hasText: /test bank/i })
          const label = ((await option.count()) ? await option.first().textContent() : await bankSelect.first().locator('option', { hasText: /state bank of india/i }).first().textContent())?.trim()
          if (label) await bankSelect.first().selectOption({ label }, ACTION).catch(() => {})
        }
        if (filled || (await visible(accountNumber)) || (await visible(netBanking)) || (await visible(testBank))) {
          if (await clickOnce('enach', submit(scope))) continue
        }
      }
      const otp = scope.locator('input[name*="otp" i], input[placeholder*="OTP" i], input[autocomplete="one-time-code"]')
      if (await visible(otp)) {
        await fillIfEmpty(otp, SANDBOX_OTP)
        await clickOnce('otp', submit(scope, OTP_SUBMIT_BUTTON))
        continue
      }
      const tab = method === 'upi' ? scope.getByText(/^UPI( ID| AutoPay)?$/i)
        : method === 'card' ? scope.getByText(/^(Cards?|Debit\/Credit Cards?|Debit Card)$/i)
          : scope.getByText(/^(Net ?Banking|Bank Account|e-?NACH|e-?Mandate)$/i)
      if (await visible(tab)) { await clickOnce(`${method}-tab`, tab, 20_000); continue }
      await report(scope)
    }
    await page.waitForTimeout(2_000)
  }
  await page.screenshot({ path: `${RESULTS_DIR}/${label}-timeout.png`, fullPage: true }).catch(() => {})
  return { approval: 'not approved within 6 minutes (see SANDBOX_SCREEN lines and the screenshots)' }
}

/** Approve one sandbox subscription now, then wait for Cashfree to settle and read it back. */
async function approve(browser, id) {
  const { method } = parseId(id)
  const before = await readSubscription(id)
  if (!before.ok) return { approval: `read before approval failed: ${before.error}` }
  if (before.subscription.status !== 'INITIALIZED') return { approval: `not approvable: status ${before.subscription.status}`, subscription: before.subscription }
  if (!before.session) return { approval: 'no subscription_session_id returned', subscription: before.subscription }
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 } })
  const page = await context.newPage()
  const label = short(id)
  let outcome
  try {
    await page.goto(`${ORIGIN}/launch#${encodeURIComponent(before.session)}`, { timeout: 60_000 })
    let lastPoll = 0
    outcome = await driveApproval(page, method, label, async () => {
      if (Date.now() - lastPoll < 5_000) return null
      lastPoll = Date.now()
      const now = await readSubscription(id)
      if (!now.ok) return null
      const s = now.subscription
      if (s.status !== 'INITIALIZED') return { approvedAt: new Date().toISOString() }
      if (s.authorization.status === 'FAILED') return { approval: 'authorization FAILED at Cashfree', subscription: s }
      return null
    })
  } finally {
    await context.close().catch(() => {})
  }
  if (!outcome.approvedAt) return outcome
  // Let Cashfree settle (eNACH: bank approval; card/UPI: the schedule date) for up to 2 minutes.
  let after = await readSubscription(id)
  for (let i = 0; i < 12 && after.ok && (after.subscription.status === 'BANK_APPROVAL_PENDING' || !after.subscription.next_schedule_date); i += 1) {
    await new Promise((r) => setTimeout(r, 10_000))
    after = await readSubscription(id)
  }
  return { ...outcome, subscription: after.ok ? after.subscription : undefined }
}

async function withBrowser(fn) {
  const { chromium } = await import('@playwright/test')
  const browser = await chromium.launch({
    args: [`--host-resolver-rules=${PRODUCTION_HOSTS.map((h) => `MAP ${h} ~NOTFOUND`).join(', ')}`],
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
  })
  const server = await startServer()
  try { return await fn(browser) } finally { await browser.close().catch(() => {}); server.close() }
}

// ---------------------------------------------------------------------------------------------------------------

async function createOne(run, method, test) {
  const id = subscriptionId(run, method, test)
  const row = { id, method, test, accepted: false }
  const start = new Date()
  const candidates = test === 4 ? lateApprovalCandidates(start) : [firstChargeFor(test, method, start)]
  const tried = []
  for (const [attempt, fcd] of candidates.entries()) {
    const offset = fcd ? Math.round((fcd.getTime() - start.getTime()) / 60_000) : null
    // Each attempt has its own idempotency key: Cashfree answers 422 when one key comes back with another body
    // (sandbox run of 31 Dec, test 4's second date).
    const key = `${id}-a${attempt}`
    const returnUrl = `${ORIGIN}/return?s=${encodeURIComponent(short(id))}`
    let res = await cf('POST', '/subscriptions', createBody({ id, method, test, firstChargeAt: fcd, returnUrl, bank: method === 'enach', inlinePlan }), key)
    if (!res.ok && method === 'enach' && res.status >= 400 && res.status < 500 && /bank|ifsc|account/i.test(String(res.body?.message ?? ''))) {
      tried.push(`bank details refused (${refusal(res)}); sent without them`)
      res = await cf('POST', '/subscriptions', createBody({ id, method, test, firstChargeAt: fcd, returnUrl, bank: false, inlinePlan }), `${key}-nobank`)
    }
    if (res.ok) {
      Object.assign(row, { accepted: true, fcdSent: fcd ? cashfreeTime(fcd) : null, subscription: pickSubscription(res.body) })
      if (test === 4) tried.push(`now+${offset}min accepted`)
      break
    }
    tried.push(`${test === 4 ? `now+${offset}min (${cashfreeTime(fcd)})` : fcd ? `first charge ${cashfreeTime(fcd)}` : 'no first charge date'} refused: ${refusal(res)}`)
    row.refusal = refusal(res)
    if (isProfileInactive(res.body)) { profileInactive ??= `POST /subscriptions: ${refusal(res)}`; break }
    if (test !== 4) break
  }
  if (tried.length) row.note = tried.join('; ')
  console.log(`SANDBOX_CREATED id=${short(id)} accepted=${row.accepted} fcd=${row.fcdSent ?? 'none'} status=${row.subscription?.status ?? '-'}${row.note ? ` note=${JSON.stringify(row.note)}` : ''}`)
  return row
}

async function readInto(row) {
  const read = await readSubscription(row.id)
  if (read.ok) row.subscription = read.subscription
  else row.note = [row.note, `read failed: ${read.error}`].filter(Boolean).join('; ')
  row.payments = await readPayments(row.id)
  if (!row.fcdSent && read.ok && read.subscription.first_charge_time) row.fcdSent = read.subscription.first_charge_time
  return row
}

async function simulateInto(row) {
  const payments = (await readPayments(row.id)) ?? []
  const notes = []
  for (const p of payments) {
    if (p.type !== 'CHARGE') continue
    if (p.status !== 'PENDING') { notes.push(`${p.type} ${p.status}${p.scheduled ? ` scheduled ${p.scheduled.slice(0, 10)}` : ''}: not simulated (must be PENDING)`); continue }
    let done = false
    for (const entityId of [p.payment_id, p.cf_payment_id].filter(Boolean)) {
      const res = await cf('POST', '/simulate', { entity: 'SUBS_PAYMENTS', entity_id: entityId, entity_simulation: { payment_status: 'SUCCESS', payment_error_code: '' } })
      if (res.ok) { notes.push(`simulated SUCCESS (${entityId === p.payment_id ? 'payment_id' : 'cf_payment_id'})`); done = true; break }
      notes.push(`simulate with ${entityId === p.payment_id ? 'payment_id' : 'cf_payment_id'} refused: ${refusal(res)}`)
    }
    if (!done) notes.push('not simulated')
  }
  if (!payments.some((p) => p.type === 'CHARGE')) notes.push('no CHARGE payment yet')
  await new Promise((r) => setTimeout(r, 10_000))
  await readInto(row)
  row.note = [row.note, ...notes].filter(Boolean).join('; ')
  return row
}

function writeOutputs(mode, rows) {
  mkdirSync(RESULTS_DIR, { recursive: true })
  writeFileSync(`${RESULTS_DIR}/results.json`, JSON.stringify({ mode, at: new Date().toISOString(), rows }, null, 2))
  for (const row of rows) {
    console.log(`SANDBOX_SUBS_RESULT ${JSON.stringify({ id: short(row.id), method: row.method, test: row.test, accepted: row.accepted, fcdSent: row.fcdSent ?? null, approvedAt: row.approvedAt ?? null, approval: row.approval ?? null, subscription: row.subscription ?? null, payments: row.payments ?? null, note: row.note ?? null })}`)
  }
  const pending = rows.filter((r) => r.subscription?.next_schedule_date)
  const summary = [
    `## Cashfree sandbox subscriptions: ${mode}`,
    '',
    `Run at ${istLabel(new Date())} (${new Date().toISOString()}). Sandbox only (${'https://sandbox.cashfree.com/pg'}), yearly PERIODIC plan ₹100.`,
    '',
    profileInactive ? `**Cashfree sandbox refused with "Profile is inactive": Subscriptions is not switched on for this sandbox account (${profileInactive}).**\n` : '',
    summaryTable(rows),
    '',
    pending.length ? '### Scheduled first charges (test 5: read, then simulate once PENDING)' : '',
    ...pending.map((r) => `- ${r.id}: next_schedule_date ${r.subscription.next_schedule_date} (${istLabel(r.subscription.next_schedule_date)}); payments: ${paymentsLine(r.payments)}`),
    '',
    `Ids for later runs: \`${rows.map((r) => r.id).join(',')}\``,
  ].join('\n')
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`)
  console.log(summary)
}

async function main() {
  if (process.env.CASHFREE_ENVIRONMENT !== 'sandbox') fail('CASHFREE_ENVIRONMENT must be sandbox.')
  if (!clientId || !clientSecret) fail('CASHFREE_TEST_CLIENT_ID / CASHFREE_TEST_CLIENT_SECRET are not set.')
  mkdirSync(RESULTS_DIR, { recursive: true })
  const mode = process.env.MODE
  const methods = parseList(process.env.METHODS, METHODS)
  const tests = parseList(process.env.TESTS, TESTS).map(Number)
  const rows = []

  if (mode === 'create') {
    const run = process.env.GITHUB_RUN_ID
    if (!/^[0-9]{1,20}$/.test(run ?? '')) fail('GITHUB_RUN_ID is missing.')
    console.log(`SANDBOX_PLAN ${PLAN_BODY.plan_id} ${await ensurePlan()}`)
    // Test 4 first, so its first charge date starts running out while the others are approved.
    for (const test of [...tests].sort((a, b) => (a === 4 ? -1 : b === 4 ? 1 : a - b))) for (const method of methods) rows.push(await createOne(run, method, test))
    console.log(`SANDBOX_SUBS_IDS=${rows.map((r) => r.id).join(',')}`)
    const toApprove = rows.filter((r) => r.accepted && r.test !== 4)
    if (toApprove.length) {
      await withBrowser(async (browser) => {
        for (const row of toApprove) {
          const outcome = await approve(browser, row.id)
          Object.assign(row, outcome)
          console.log(`SANDBOX_APPROVAL id=${short(row.id)} ${outcome.approvedAt ? `approved=${istLabel(outcome.approvedAt)}` : `result=${JSON.stringify(outcome.approval)}`}`)
        }
      })
    }
    if (profileInactive) console.log(`SANDBOX_PROFILE_INACTIVE ${profileInactive}`)
    for (const row of rows) if (row.accepted) await readInto(row)
    for (const row of rows.filter((r) => r.test === 4 && r.accepted)) {
      row.approval = `left unapproved: approve after ${istLabel(row.fcdSent)}`
    }
  } else if (mode === 'approve' || mode === 'read' || mode === 'simulate') {
    const ids = parseIds(process.env.IDS, { methods, tests })
    if (!ids.length) fail('IDS is empty: give the sandbox subscription ids (or run:<create run id>).')
    for (const id of ids) rows.push({ id, ...parseId(id) })
    if (mode === 'approve') {
      await withBrowser(async (browser) => {
        for (const row of rows) {
          const before = await readSubscription(row.id)
          const fcd = before.ok ? before.subscription.first_charge_time : null
          if (row.test === 4 && fcd && Date.parse(fcd) > Date.now()) {
            row.approval = `skipped: its first charge date ${istLabel(fcd)} has not passed yet`
            continue
          }
          row.fcdSent = fcd
          const outcome = await approve(browser, row.id)
          Object.assign(row, outcome)
          console.log(`SANDBOX_APPROVAL id=${short(row.id)} ${outcome.approvedAt ? `approved=${istLabel(outcome.approvedAt)}` : `result=${JSON.stringify(outcome.approval)}`}`)
        }
      })
      for (const row of rows) await readInto(row)
    } else if (mode === 'read') {
      for (const row of rows) await readInto(row)
    } else {
      for (const row of rows) await simulateInto(row)
    }
  } else {
    fail('MODE must be create, approve, read or simulate.')
  }
  writeOutputs(mode, rows)
}

await main()
