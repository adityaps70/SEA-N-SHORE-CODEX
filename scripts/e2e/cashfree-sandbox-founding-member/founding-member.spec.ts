// Founding Member sandbox E2E (owner, 1 Jan 2027): the full test purchase in Cashfree's SANDBOX, with a screenshot at
// every step. One fixture member signs in, opens the Founding Member card, accepts the terms, pays ₹50,000 in Cashfree's
// sandbox (test UPI or test card), comes back, and the runner's throwaway database must show: the order paid, Creator
// Pro for life (no end date), the badge, the GST invoice with SAC 998439 and 18% GST included, one place fewer. Then the
// member's own refund within 7 days, in Cashfree's sandbox, must end the plan and the badge and free the place.
//
// The Founding Member switch is ON only in the runner's throwaway database (seed.ts). Cashfree's production hosts are
// unreachable from the runner and from this browser; every Cashfree call here goes to https://sandbox.cashfree.com only.
import { createHmac } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Browser, type Frame, type Page } from '@playwright/test'
import pg from 'pg'

const fixtures = JSON.parse(readFileSync(process.env.SANDBOX_FIXTURES_PATH ?? '/tmp/fm-sandbox-fixtures.json', 'utf8')) as { memberId: string; memberSlug: string }
const db = new pg.Pool({
  host: process.env.AURORA_HOST, port: Number(process.env.AURORA_PORT ?? 5432), database: process.env.AURORA_DATABASE,
  user: process.env.AURORA_USER, password: process.env.AURORA_PASSWORD, max: 2,
})
const one = async (text: string, values: unknown[]) => (await db.query(text, values)).rows[0] ?? null

// The owner's figures (1 Jan 2027): ₹50,000 once, GST 18% included, SAC 998439, 10 places, 7-day refund, terms 2027-01-v1.
const PRICE_MINOR = 5_000_000
const SAC = '998439'
const GST_BASIS_POINTS = 1800
const SEAT_LIMIT = 10
const TERMS_VERSION = '2027-01-v1'
const AVAILABLE_UNTIL = 'Available until 31 March 2027'

// Only ever Cashfree's sandbox, whatever the environment says.
const CASHFREE_SANDBOX = 'https://sandbox.cashfree.com/pg'
const CASHFREE_API_VERSION = '2026-01-01'

// Cashfree's documented sandbox test methods: a UPI ID that always succeeds, and a test card (fixture name only).
const SANDBOX_UPI = 'testsuccess@gocash'
const SANDBOX_CARD = { number: '4111 1111 1111 1111', expiry: '12/30', cvv: '123', name: 'Sandbox Founder' }
const SANDBOX_OTP = '111000'

const SHOTS = process.env.FM_SHOTS_DIR ?? '/tmp/fm-sandbox-shots'
mkdirSync(SHOTS, { recursive: true })
let shotNumber = 0
const results: Array<{ step: string; result: 'pass' | 'fail' | 'skipped'; detail?: string }> = []

async function shot(page: Page, name: string) {
  shotNumber += 1
  const file = join(SHOTS, `${String(shotNumber).padStart(2, '0')}-${name}.png`)
  await page.screenshot({ path: file, fullPage: true }).catch(async () => { await page.screenshot({ path: file }).catch(() => {}) })
  console.log(`FM_SANDBOX_SHOT ${file}`)
}

/** Runs one named check, records pass or fail for the summary, and rethrows a failure. */
async function step(name: string, work: () => Promise<void>) {
  await test.step(name, async () => {
    try {
      await work()
      results.push({ step: name, result: 'pass' })
      console.log(`FM_SANDBOX_STEP_PASSED ${name}`)
    } catch (error) {
      results.push({ step: name, result: 'fail', detail: (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 300) })
      console.log(`FM_SANDBOX_STEP_FAILED ${name}`)
      throw error
    }
  })
}

test.afterAll(async () => {
  writeFileSync(join(SHOTS, 'summary.json'), JSON.stringify({ results }, null, 2))
  await db.end()
})

async function signIn(page: Page) {
  await page.goto('/auth/sign-in')
  await page.locator('input[name="email"]').fill(process.env.E2E_MEMBER_EMAIL!)
  await page.locator('input[name="password"]').fill(process.env.E2E_MEMBER_PASSWORD!)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/home(\?|$)/, { timeout: 60_000 })
}

/** The public plans page for a visitor (a fresh, signed-out browser context): the places left, as everyone sees them. */
async function visitorPricing(browser: Browser, name: string, placesLine: RegExp) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 2 })
  try {
    const page = await context.newPage()
    await page.goto('/pricing')
    const card = page.locator('#founding-member')
    await expect(card).toBeVisible()
    await expect(card).toContainText(placesLine)
    await card.scrollIntoViewIfNeeded()
    await shot(page, name)
  } finally {
    await context.close()
  }
}

async function openFoundingCard(page: Page) {
  await page.goto('/settings/billing?plan=founding_member#founding-member')
  const card = page.locator('#founding-member')
  await expect(card).toBeVisible()
  return card
}

async function visibleIn(scope: Page | Frame, locator: ReturnType<Page['locator']>) {
  try { return await locator.first().isVisible() } catch { return false }
}

// Cashfree's submit buttons, matched by their whole accessible name (as in the checkout E2E, cashfree-sandbox/checkout.spec.ts).
const SUBMIT_BUTTON = /^(proceed to pay|verify and pay|pay now|pay ₹ ?[\d,.]+|verify|continue)$/i
const OTP_SUBMIT_BUTTON = /^(submit|verify|confirm|continue|submit otp|verify otp)$/i
const SKIP_SAVING_CARD_BUTTON = /^pay without saving the card$/i
const ACTION_TIMEOUT = { timeout: 10_000 }

function submitButton(scope: Page | Frame, name: RegExp = SUBMIT_BUTTON) {
  return scope.getByRole('button', { name }).and(scope.locator(':enabled'))
}

async function fillIfEmpty(locator: ReturnType<Page['locator']>, value: string) {
  const field = locator.first()
  if (!(await field.isVisible().catch(() => false))) return
  if ((await field.inputValue(ACTION_TIMEOUT).catch(() => '')).trim() === '') await field.fill(value, ACTION_TIMEOUT).catch(() => {})
}

/**
 * Drives whichever Cashfree sandbox screen is showing until `done()` reports the server confirmed the payment (the
 * same steps as the checkout E2E), with one screenshot of each Cashfree screen the first time it shows.
 */
async function completeSandboxPayment(page: Page, done: () => Promise<boolean>) {
  const deadline = Date.now() + 6 * 60_000
  const lastSubmit = new Map<string, number>()
  const seen = new Set<string>()
  const screen = async (scope: Page | Frame, key: string) => {
    if (seen.has(key)) return
    seen.add(key)
    const holder = 'page' in scope ? scope.page() : scope
    await shot(holder, `cashfree-${key}`)
  }
  const submitOnce = async (scope: Page | Frame, key: string, button: ReturnType<Page['locator']>) => {
    if (Date.now() - (lastSubmit.get(key) ?? 0) < 15_000) return
    if (key === 'card' && lastSubmit.has('save-card-prompt')) return
    if (!(await visibleIn(scope, button))) return
    await screen(scope, key)
    lastSubmit.set(key, Date.now())
    console.log(`SANDBOX_STEP item=founding_member screen=${key}`)
    await button.first().click(ACTION_TIMEOUT).catch(() => {})
  }
  const reported = new Set<string>()
  const reportScreen = async (scope: Page | Frame) => {
    const names = (await scope.getByRole('button').evaluateAll((els) => els
      .filter((el) => (el as HTMLElement).offsetParent !== null)
      .map((el) => (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40))
      .filter(Boolean)).catch(() => [] as string[])).slice(0, 15)
    // Long path segments are Cashfree session tokens: keep them out of the log.
    const path = new URL(scope.url()).pathname.split('/').map((part) => (part.length > 24 ? '…' : part)).join('/')
    const line = `url=${path} buttons=${JSON.stringify(names)}`
    if (reported.has(line)) return
    reported.add(line)
    console.log(`SANDBOX_SCREEN item=founding_member ${line}`)
  }
  while (Date.now() < deadline) {
    if (await done()) return
    const scopes: Array<Page | Frame> = [...page.context().pages().filter((p) => /cashfree\.com/.test(p.url())), ...page.frames().filter((f) => /cashfree\.com/.test(f.url()))]
    for (const scope of scopes) {
      const skipSavingCard = scope.getByRole('button', { name: SKIP_SAVING_CARD_BUTTON })
      if (await visibleIn(scope, skipSavingCard)) { await submitOnce(scope, 'save-card-prompt', skipSavingCard); continue }
      const simulatorSuccess = scope.locator('#status-container [data-status="SUCCESS"]')
      if (await visibleIn(scope, simulatorSuccess)) {
        await fillIfEmpty(scope.locator('#basic-otp'), SANDBOX_OTP)
        await submitOnce(scope, 'simulator-status', simulatorSuccess)
        await submitOnce(scope, 'simulator-submit', scope.locator('button:enabled', { hasText: /Submit\s*$/ }))
        continue
      }
      const upiId = scope.locator('input[placeholder*="UPI" i], input[name*="vpa" i], input[placeholder*="@"]')
      if (await visibleIn(scope, upiId)) {
        await fillIfEmpty(upiId, SANDBOX_UPI)
        await submitOnce(scope, 'upi', submitButton(scope))
        continue
      }
      const cardNumber = scope.locator('input#cardNumber, input[autocomplete="cc-number"], input[placeholder*="card number" i]')
      if (await visibleIn(scope, cardNumber)) {
        await fillIfEmpty(cardNumber, SANDBOX_CARD.number)
        await fillIfEmpty(scope.locator('input#validThrough, input[autocomplete="cc-exp"]'), SANDBOX_CARD.expiry)
        await fillIfEmpty(scope.locator('input#cvv, input[autocomplete="cc-csc"]'), SANDBOX_CARD.cvv)
        await fillIfEmpty(scope.locator('input#cardHolderName, input[autocomplete="cc-name"]'), SANDBOX_CARD.name)
        await submitOnce(scope, 'card', submitButton(scope))
        continue
      }
      const otp = scope.locator('input[name*="otp" i], input[placeholder*="OTP" i], input[autocomplete="one-time-code"]')
      if (await visibleIn(scope, otp)) {
        await fillIfEmpty(otp, SANDBOX_OTP)
        await submitOnce(scope, 'otp', submitButton(scope, OTP_SUBMIT_BUTTON))
        continue
      }
      const success = scope.getByRole('button', { name: /^(success|authori[sz]e|approve|simulate success)$/i })
      if (await visibleIn(scope, success)) { await submitOnce(scope, 'simulator', success); continue }
      const upiTab = scope.getByText(/^UPI( ID)?$/i)
      if (await visibleIn(scope, upiTab)) { await screen(scope, 'methods'); await upiTab.first().click(ACTION_TIMEOUT).catch(() => {}); continue }
      const cardTab = scope.getByText(/^(Cards?|Debit\/Credit Card)$/i)
      if (await visibleIn(scope, cardTab)) { await screen(scope, 'methods'); await cardTab.first().click(ACTION_TIMEOUT).catch(() => {}); continue }
      await reportScreen(scope)
    }
    await page.waitForTimeout(2_000)
  }
  await shot(page, 'cashfree-timeout')
  throw new Error('the sandbox payment was not confirmed within 6 minutes')
}

/** Cashfree sandbox, read-only: the refunds of one order. Test keys only, sandbox host only. */
async function sandboxRefunds(providerOrderId: string) {
  expect(process.env.CASHFREE_ENVIRONMENT).toBe('sandbox')
  expect(providerOrderId).toMatch(/^pln_[0-9a-f]{32}$/)
  const response = await fetch(`${CASHFREE_SANDBOX}/orders/${providerOrderId}/refunds`, {
    headers: {
      'x-client-id': process.env.CASHFREE_CLIENT_ID!,
      'x-client-secret': process.env.CASHFREE_CLIENT_SECRET!,
      'x-api-version': CASHFREE_API_VERSION,
      accept: 'application/json',
    },
  })
  if (!response.ok) throw new Error(`Cashfree sandbox answered HTTP ${response.status} for the order's refunds`)
  return await response.json() as Array<Record<string, unknown>>
}

test('self-test: the card and the terms, with the switch on in this database only', async ({ page, browser }) => {
  await step('visitor sees the card: 10 of 10 places, available until 31 March 2027', async () => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 2 })
    try {
      const visitor = await context.newPage()
      await visitor.goto('/pricing')
      const card = visitor.locator('#founding-member')
      await expect(card).toBeVisible()
      await expect(card).toContainText('₹50,000')
      await expect(card).toContainText('GST included')
      await expect(card).toContainText(`${SEAT_LIMIT} of ${SEAT_LIMIT} places left`)
      await card.scrollIntoViewIfNeeded()
      await shot(visitor, 'self-test-pricing-visitor')
    } finally {
      await context.close()
    }
  })
  await step('member signs in and opens the card in Plan & billing', async () => {
    await signIn(page)
    const card = await openFoundingCard(page)
    await expect(card).toContainText(AVAILABLE_UNTIL)
    await expect(card).toContainText(`${SEAT_LIMIT} of ${SEAT_LIMIT} places left`)
    await expect(card.getByRole('heading', { name: 'Founding Member terms' })).toBeVisible()
    await expect(card.getByText('Draft wording')).toHaveCount(0)
    await expect(card.getByRole('checkbox')).not.toBeChecked()
    await card.scrollIntoViewIfNeeded()
    await shot(page, 'self-test-card-signed-in')
  })
  console.log('FM_SANDBOX_SELF_TEST_PASSED')
})

test('the full Founding Member purchase and refund in Cashfree sandbox', async ({ page, browser }) => {
  test.skip(process.env.RUN_PURCHASE !== 'true', 'manual start with purchase=true only')
  expect(process.env.CASHFREE_ENVIRONMENT).toBe('sandbox')
  let order: pg.QueryResultRow | null = null
  let invoice: pg.QueryResultRow | null = null

  await step('1. visitor sees 10 of 10 places before the purchase', async () => {
    await visitorPricing(browser, 'pricing-before', new RegExp(`^.*${SEAT_LIMIT} of ${SEAT_LIMIT} places left`, 's'))
  })

  await step('2. member signs in and opens the card', async () => {
    await signIn(page)
    const card = await openFoundingCard(page)
    await expect(card).toContainText(AVAILABLE_UNTIL)
    await card.scrollIntoViewIfNeeded()
    await shot(page, 'card-open')
  })

  await step('3. Pay stays off until the terms are accepted; the member accepts them', async () => {
    const card = page.locator('#founding-member')
    await expect(card.getByRole('button', { name: 'Accept the terms to continue' })).toBeDisabled()
    await card.getByLabel('Billing state').filter({ visible: true }).selectOption('27')
    await card.getByRole('checkbox').check()
    await expect(card.getByRole('button', { name: /^Pay ₹50,000 and become a Founding Member/ })).toBeEnabled()
    await shot(page, 'terms-accepted')
  })

  await step('4. pays ₹50,000 in Cashfree sandbox and comes back', async () => {
    const card = page.locator('#founding-member')
    await card.getByRole('button', { name: /^Pay ₹50,000 and become a Founding Member/ }).click()
    await completeSandboxPayment(page, async () => Boolean(await one(
      `select 1 from public.lifetime_plan_orders where profile_id = $1 and status = 'paid' and access_granted_at is not null`,
      [fixtures.memberId],
    )))
    await page.waitForTimeout(3_000)
    await shot(page, 'back-from-cashfree')
  })

  await step('5. the order is paid: ₹50,000, GST 18% included, terms 2027-01-v1', async () => {
    order = await one(`select * from public.lifetime_plan_orders where profile_id = $1 and status = 'paid'`, [fixtures.memberId])
    expect(order).not.toBeNull()
    expect(order!.provider_order_id).toMatch(/^pln_[0-9a-f]{32}$/)
    expect(Number(order!.amount_minor)).toBe(PRICE_MINOR)
    expect(Number(order!.paid_amount_minor)).toBe(PRICE_MINOR)
    expect(order!.gst_rate_basis_points).toBe(GST_BASIS_POINTS)
    expect(Number(order!.taxable_minor) + Number(order!.gst_minor)).toBe(PRICE_MINOR)
    expect(order!.terms_version).toBe(TERMS_VERSION)
    expect(order!.refund_due_reason).toBeNull()
    expect(order!.provider_payment_id).toBeTruthy()
    console.log(`FM_SANDBOX_ORDER_PAID amount_minor=${order!.paid_amount_minor} taxable_minor=${order!.taxable_minor} gst_minor=${order!.gst_minor}`)
  })

  await step('6. Creator Pro for life: a lifetime row with no end date', async () => {
    const plan = await one(
      `select plan_code, status, billing_provider, current_period_ends_at, provider_subscription_id from public.account_subscriptions
        where profile_id = $1 and billing_provider = 'lifetime'`,
      [fixtures.memberId],
    )
    expect(plan).toMatchObject({ plan_code: 'creator_pro', status: 'active', billing_provider: 'lifetime', current_period_ends_at: null })
    expect(plan!.provider_subscription_id).toBe(order!.provider_order_id)
    const card = await openFoundingCard(page)
    await expect(card).toContainText('Your plan')
    await expect(card).toContainText(/You are a Founding Member since \d{1,2} [A-Z][a-z]+ \d{4}: Creator Pro for life\./)
    await card.scrollIntoViewIfNeeded()
    await shot(page, 'plan-lifetime')
    console.log('FM_SANDBOX_LIFETIME_ACCESS plan=creator_pro ends=never')
  })

  await step('7. the Founding Member badge shows next to the name', async () => {
    await page.goto('/profile')
    await expect(page.getByLabel('Founding Member').first()).toBeVisible()
    await shot(page, 'badge-on-profile')
  })

  await step('8. the GST invoice: SAC 998439, GST 18% included in ₹50,000', async () => {
    invoice = await one(`select * from public.tax_invoices where lifetime_order_id = $1`, [order!.id])
    expect(invoice).not.toBeNull()
    expect(invoice!.order_id).toBeNull()
    expect(invoice!.sac).toBe(SAC)
    expect(invoice!.gst_rate_basis_points).toBe(GST_BASIS_POINTS)
    expect(invoice!.currency).toBe('INR')
    expect(Number(invoice!.total_minor)).toBe(PRICE_MINOR)
    const tax = Number(invoice!.cgst_minor) + Number(invoice!.sgst_minor) + Number(invoice!.igst_minor)
    expect(Number(invoice!.taxable_minor) + tax).toBe(PRICE_MINOR)
    // 18% on the taxable value, to the rupee: ₹50,000 / 1.18 = ₹42,372.88 taxable, ₹7,627.12 GST.
    expect(Math.abs(tax - Math.round(Number(invoice!.taxable_minor) * 0.18))).toBeLessThanOrEqual(2)
    const pdf = await page.request.get(`/api/learn/invoices/${invoice!.id}`)
    expect(pdf.status()).toBe(200)
    expect(pdf.headers()['content-type']).toContain('application/pdf')
    const card = await openFoundingCard(page)
    await expect(card.getByRole('link', { name: 'Download your GST invoice (PDF)' })).toBeVisible()
    await shot(page, 'invoice-link')
    console.log(`FM_SANDBOX_INVOICE sac=${invoice!.sac} gst_rate_basis_points=${invoice!.gst_rate_basis_points} taxable_minor=${invoice!.taxable_minor} gst_minor=${tax} total_minor=${invoice!.total_minor} supply=${invoice!.supply_type}`)
  })

  await step('9. one place fewer: 9 of 10 places left', async () => {
    await visitorPricing(browser, 'pricing-after-purchase', new RegExp(`${SEAT_LIMIT - 1} of ${SEAT_LIMIT} places left`))
  })

  await step('10. the member asks for a full refund within 7 days', async () => {
    const card = await openFoundingCard(page)
    await card.getByRole('button', { name: /^Ask for a full refund \(until \d{1,2} [A-Z][a-z]+ \d{4}\)$/ }).click()
    await expect(card.getByText(/^Refund ₹50,000 in full\?/)).toBeVisible()
    await shot(page, 'refund-confirm')
    await card.getByRole('button', { name: 'Yes, refund in full' }).click()
    await expect(card.getByRole('status')).toContainText(/refund/i, { timeout: 60_000 })
    await shot(page, 'refund-requested')
  })

  await step('11. Cashfree sandbox confirms the refund', async () => {
    let current = await one(`select status, refund_status, provider_refund_id from public.lifetime_plan_orders where id = $1`, [order!.id])
    console.log(`FM_SANDBOX_REFUND_STARTED status=${current!.status} refund_status=${current!.refund_status}`)
    if (current!.status !== 'refunded') {
      expect(current!.refund_status).toBe('pending')
      // The runner cannot receive Cashfree's refund webhook, so the test reads the refund from Cashfree's sandbox until
      // it is SUCCESS and hands that same refund to the app's webhook, signed as Cashfree signs it (the sandbox key).
      let refund: Record<string, unknown> | undefined
      const deadline = Date.now() + 10 * 60_000
      while (Date.now() < deadline) {
        refund = (await sandboxRefunds(order!.provider_order_id)).find((r) => String(r.cf_refund_id) === String(current!.provider_refund_id))
        console.log(`FM_SANDBOX_REFUND_STATUS cashfree=${refund?.refund_status ?? 'missing'}`)
        if (refund?.refund_status === 'SUCCESS') break
        await page.waitForTimeout(15_000)
      }
      expect(refund?.refund_status, 'Cashfree sandbox processed the refund').toBe('SUCCESS')
      const body = JSON.stringify({ data: { refund }, event_time: new Date().toISOString(), type: 'REFUND_STATUS_WEBHOOK' })
      const timestamp = String(Date.now())
      const signature = createHmac('sha256', process.env.CASHFREE_CLIENT_SECRET!).update(timestamp + body, 'utf8').digest('base64')
      const delivered = await page.request.post('/api/payments/cashfree/webhook', {
        headers: { 'content-type': 'application/json', 'x-webhook-timestamp': timestamp, 'x-webhook-signature': signature, 'x-webhook-version': CASHFREE_API_VERSION },
        data: body,
      })
      expect(delivered.status()).toBe(200)
      console.log('FM_SANDBOX_REFUND_WEBHOOK_RELAYED cashfree_status=SUCCESS')
      current = await one(`select status, refund_status, provider_refund_id from public.lifetime_plan_orders where id = $1`, [order!.id])
    }
    expect(current).toMatchObject({ status: 'refunded' })
  })

  await step('12. the refund ends the plan and the badge, with a credit note', async () => {
    const refunded = await one(`select status, refunded_at, access_revoked_at from public.lifetime_plan_orders where id = $1`, [order!.id])
    expect(refunded!.refunded_at).not.toBeNull()
    expect(refunded!.access_revoked_at).not.toBeNull()
    const current = await one(
      `select count(*)::int as n from public.account_subscriptions where profile_id = $1 and billing_provider = 'lifetime' and status in ('active', 'trialing', 'past_due')`,
      [fixtures.memberId],
    )
    expect(current!.n).toBe(0)
    const note = await one(`select total_minor from public.tax_credit_notes where invoice_id = $1`, [invoice!.id])
    expect(Number(note?.total_minor)).toBe(PRICE_MINOR)
    await page.goto('/profile')
    await expect(page.getByLabel('Founding Member')).toHaveCount(0)
    await shot(page, 'badge-gone')
    const card = await openFoundingCard(page)
    await expect(card).toContainText(AVAILABLE_UNTIL)
    await card.scrollIntoViewIfNeeded()
    await shot(page, 'card-after-refund')
    console.log('FM_SANDBOX_REFUNDED access=ended badge=gone credit_note=issued')
  })

  await step('13. the place is free again: 10 of 10 places left', async () => {
    await visitorPricing(browser, 'pricing-after-refund', new RegExp(`${SEAT_LIMIT} of ${SEAT_LIMIT} places left`))
  })

  console.log('FM_SANDBOX_PURCHASE_RESULT paid=yes lifetime=yes badge=yes invoice_sac=998439 gst=18_included places=9_of_10 refund=yes place_freed=yes')
})
