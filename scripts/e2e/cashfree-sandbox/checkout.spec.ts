// Cashfree sandbox checkout E2E: one signed-in member buys a course, an organization Pro plan, an event ticket and
// (owner 30 Nov) Creator Pro after its free trial, with Start again, and (owner 1 Dec) an Organization Pro coupon
// through Cashfree's SANDBOX, on the app copy built with the Content Security Policy ENFORCED. Each checkout must end
// paid in the runner's database (the server's own confirmation with Cashfree), with no CSP violation on our pages.
// Plan coupons Part B (owner 1 Dec): a 20%-off coupon whose first charge, raised by the billing job, must be the
// discounted amount. That step is the gating check: Part B is not merged or deployed until it passes.
import { readFileSync } from 'node:fs'
import { expect, test, type Frame, type Page } from '@playwright/test'
import pg from 'pg'

const fixtures = JSON.parse(readFileSync(process.env.SANDBOX_FIXTURES_PATH ?? '/tmp/cashfree-sandbox-fixtures.json', 'utf8')) as {
  memberId: string; courseSlug: string; courseId: string; eventId: string; companyId: string; couponCompanyId: string; couponCode: string
  discountCompanyId: string; discountCouponCode: string
}
const db = new pg.Pool({
  host: process.env.AURORA_HOST, port: Number(process.env.AURORA_PORT ?? 5432), database: process.env.AURORA_DATABASE,
  user: process.env.AURORA_USER, password: process.env.AURORA_PASSWORD, max: 2,
})
const one = async (text: string, values: unknown[]) => (await db.query(text, values)).rows[0] ?? null

// Cashfree's documented sandbox test methods: a UPI ID that always succeeds, and a test card.
const SANDBOX_UPI = 'testsuccess@gocash'
const SANDBOX_CARD = { number: '4111 1111 1111 1111', expiry: '12/30', cvv: '123', name: 'Sandbox Buyer' }
const SANDBOX_OTP = '111000'

type Violation = { directive: string; blocked: string; source: string; page: string }
let violations: Violation[] = []

test.beforeEach(async ({ context }) => {
  violations = []
  // Record every CSP violation on our own documents (the policy is enforced in this build).
  await context.exposeBinding('__recordCsp', ({ page }, v: Omit<Violation, 'page'>) => { violations.push({ ...v, page: page.url() }) })
  await context.addInitScript(() => {
    if (!location.origin.startsWith('http://127.0.0.1')) return
    document.addEventListener('securitypolicyviolation', (event) => {
      // @ts-expect-error exposed by the test
      window.__recordCsp({ directive: event.effectiveDirective, blocked: event.blockedURI, source: event.sourceFile })
    })
  })
})

test.afterAll(async () => { await db.end() })

async function signIn(page: Page) {
  await page.goto('/auth/sign-in')
  await page.locator('input[name="email"]').fill(process.env.E2E_MEMBER_EMAIL!)
  await page.locator('input[name="password"]').fill(process.env.E2E_MEMBER_PASSWORD!)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL(/\/home(\?|$)/, { timeout: 60_000 })
}

async function visibleIn(scope: Page | Frame, locator: ReturnType<Page['locator']>) {
  try { return await locator.first().isVisible() } catch { return false }
}

/**
 * Cashfree's submit buttons, matched by their whole accessible name. A loose /pay/ also matches the Samsung Pay
 * wallet tile above the card form (role="button", shown first), which opens Samsung's QR screen instead of paying.
 * A disabled "Proceed to Pay" is named "Proceed to Pay button is disabled", so the anchored name skips it too.
 */
const SUBMIT_BUTTON = /^(proceed to pay|verify and pay|pay now|pay ₹ ?[\d,.]+|verify|continue)$/i
const OTP_SUBMIT_BUTTON = /^(submit|verify|confirm|continue|submit otp|verify otp)$/i
// After "Proceed to Pay" Cashfree may offer to save the card ("Pay and Save Card"); the test card is never saved.
const SKIP_SAVING_CARD_BUTTON = /^pay without saving the card$/i
// No single Cashfree action may hold the loop: a click on a covered button otherwise waits for the whole test.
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
 * Drives whichever Cashfree sandbox screen is showing until `done()` reports the server confirmed the payment:
 * choose UPI (or card), enter the sandbox details, approve the sandbox simulator's success step.
 * Each screen's submit is pressed at most once every 15 seconds, so a slow sandbox is not sent the same form twice.
 */
async function completeSandboxPayment(page: Page, done: () => Promise<boolean>, label: string) {
  const deadline = Date.now() + 6 * 60_000
  const lastSubmit = new Map<string, number>()
  const submitOnce = async (scope: Page | Frame, key: string, button: ReturnType<Page['locator']>) => {
    if (Date.now() - (lastSubmit.get(key) ?? 0) < 15_000) return
    // Once the save-card prompt is answered the card form underneath is not sent again while Cashfree processes it.
    if (key === 'card' && lastSubmit.has('save-card-prompt')) return
    if (!(await visibleIn(scope, button))) return
    lastSubmit.set(key, Date.now())
    console.log(`SANDBOX_STEP item=${label} screen=${key}`)
    await button.first().click(ACTION_TIMEOUT).catch(() => {})
  }
  // A Cashfree screen none of the steps below knows: log its button names once (sandbox labels only), for the fix.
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
    console.log(`SANDBOX_SCREEN item=${label} ${line}`)
  }
  let step = 0
  while (Date.now() < deadline) {
    if (await done()) return
    const scopes: Array<Page | Frame> = [...page.context().pages().filter((p) => /cashfree\.com/.test(p.url())), ...page.frames().filter((f) => /cashfree\.com/.test(f.url()))]
    for (const scope of scopes) {
      // Checked first: the card form stays underneath this prompt and still counts as visible.
      const skipSavingCard = scope.getByRole('button', { name: SKIP_SAVING_CARD_BUTTON })
      if (await visibleIn(scope, skipSavingCard)) { await submitOnce(scope, 'save-card-prompt', skipSavingCard); continue }
      // Cashfree's sandbox bank simulator (payments-test.cashfree.com, its own window): OTP 111000, choose the SUCCESS
      // status (a <div data-status>, not a button), then Submit, which stays disabled until a status is chosen.
      // Checked before the generic OTP step, whose selector also matches this page's OTP field.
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
      // Sandbox simulators show an explicit success choice.
      const success = scope.getByRole('button', { name: /^(success|authori[sz]e|approve|simulate success)$/i })
      if (await visibleIn(scope, success)) { await submitOnce(scope, 'simulator', success); continue }
      const upiTab = scope.getByText(/^UPI( ID)?$/i)
      if (await visibleIn(scope, upiTab)) { await upiTab.first().click(ACTION_TIMEOUT).catch(() => {}); continue }
      const cardTab = scope.getByText(/^(Cards?|Debit\/Credit Card)$/i)
      if (await visibleIn(scope, cardTab)) { await cardTab.first().click(ACTION_TIMEOUT).catch(() => {}); continue }
      await reportScreen(scope)
    }
    step += 1
    if (step % 15 === 0) await page.screenshot({ path: `/tmp/cashfree-sandbox-results/${label}-waiting-${step}.png` }).catch(() => {})
    await page.waitForTimeout(2_000)
  }
  throw new Error(`${label}: the sandbox payment was not confirmed within 6 minutes`)
}

function expectNoViolations() {
  for (const v of violations) console.log(`SANDBOX_CSP_VIOLATION directive=${v.directive} blocked=${v.blocked} source=${v.source} page=${new URL(v.page).pathname}`)
  expect(violations, 'no CSP violation on our pages with the policy enforced').toEqual([])
}

test('sign-in through the Cognito stand-in, with the CSP enforced', async ({ page }) => {
  const response = await page.goto('/auth/sign-in')
  expect(response?.headers()['content-security-policy'], 'this build sends the enforced policy').toBeTruthy()
  expect(response?.headers()['content-security-policy-report-only']).toBeUndefined()
  await signIn(page)
  // Signed in: the course page renders its purchase panel (without Cashfree keys it says purchases open soon).
  await page.goto(`/learn/courses/${fixtures.courseSlug}`)
  await expect(page.getByRole('heading', { name: 'Course access' })).toBeVisible()
  await page.goto(`/events/${fixtures.eventId}`)
  await expect(page.getByRole('heading', { name: 'Sandbox Checkout Event' })).toBeVisible()
  await page.goto(`/settings/billing/organizations/${fixtures.companyId}`)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  expectNoViolations()
  console.log('SANDBOX_SIGN_IN_PASSED csp=enforced')
})

test('sandbox checkouts with the CSP enforced: course, organization Pro plan, event ticket', async ({ page }) => {
  test.skip(process.env.RUN_CHECKOUTS !== 'true', 'manual start only')
  expect(process.env.CASHFREE_ENVIRONMENT).toBe('sandbox')
  await signIn(page)

  await test.step('course', async () => {
    await page.goto(`/learn/courses/${fixtures.courseSlug}#course-access`)
    // While the page streams, React can hold a hidden copy of the purchase panel (<div hidden id="S:…">) next to the
    // shown one, so both selects match the label: use the one the member can see.
    await page.getByLabel('Billing state').filter({ visible: true }).selectOption('27')
    await page.getByRole('button', { name: /^Buy course/ }).filter({ visible: true }).click()
    await completeSandboxPayment(page, async () => Boolean(await one(
      `select 1 from public.course_payment_orders o join public.learning_enrollments e on e.payment_order_id = o.id
        where o.profile_id = $1 and o.course_id = $2 and o.status = 'paid' and o.provider = 'cashfree' and o.enrollment_confirmed_at is not null
          and e.status = 'active'`,
      [fixtures.memberId, fixtures.courseId],
    )), 'course')
    console.log('SANDBOX_CHECKOUT_PAID item=course')
  })

  await test.step('event ticket', async () => {
    await page.goto(`/events/${fixtures.eventId}`)
    // The page's own button, not the phone sticky bar's copy of it.
    await page.getByRole('button', { name: /^Pay .* and register$/ }).filter({ visible: true }).click()
    await completeSandboxPayment(page, async () => Boolean(await one(
      `select 1 from public.event_payment_orders o join public.event_attendees a on a.payment_order_id = o.id
        where o.event_id = $1 and o.profile_id = $2 and a.user_id = $2 and o.status = 'paid' and o.provider = 'cashfree' and o.registration_confirmed_at is not null`,
      [fixtures.eventId, fixtures.memberId],
    )), 'event')
    console.log('SANDBOX_CHECKOUT_PAID item=event_ticket')
  })

  const runPro = process.env.RUN_PRO_PLAN === 'true'
  if (!runPro) console.log('SANDBOX_CHECKOUT_SKIPPED item=organization_pro reason=sandbox_subscriptions_not_enabled')
  if (runPro) await test.step('organization Pro plan', async () => {
    await page.goto(`/settings/billing/organizations/${fixtures.companyId}`)
    const popup = page.context().waitForEvent('page', { timeout: 60_000 }).catch(() => null)
    await page.getByRole('button', { name: /^Set up auto-pay/ }).click()
    const contactPhone = page.getByLabel('Mobile number')
    if (await contactPhone.isVisible().catch(() => false)) {
      await contactPhone.fill('9000000001')
      await page.getByRole('button', { name: /continue|set up auto-pay/i }).first().click()
    }
    await popup
    await completeSandboxPayment(page, async () => Boolean(await one(
      `select 1 from public.subscription_checkouts c join public.account_subscriptions s on s.provider_subscription_id = c.provider_subscription_id
        where c.company_id = $1 and c.plan_code = 'organization_pro' and c.status = 'active' and c.provider_environment = 'sandbox'
          and s.status = 'active' and s.billing_provider = 'cashfree'`,
      [fixtures.companyId],
    )), 'pro-plan')
    console.log('SANDBOX_CHECKOUT_PAID item=organization_pro')
  })

  // Owner (30 Nov): the Creator Pro free trial, then auto-pay with its first charge after the trial (Cashfree's
  // refundable ₹1 check, said before Cashfree opens). The first Cashfree window is abandoned, "Start again" cancels
  // that setup, and the second is approved: exactly one plan, on the new mandate, and the old one stays cancelled.
  if (!runPro) console.log('SANDBOX_CHECKOUT_SKIPPED item=creator_pro_trial_restart reason=sandbox_subscriptions_not_enabled')
  if (runPro) await test.step('Creator Pro trial: ₹1 notice, Start again, one plan', async () => {
    await page.goto('/settings/billing')
    await page.getByRole('button', { name: /^Start free trial — \d+ months of Creator Pro$/ }).click()
    await expect(page.getByRole('status').filter({ hasText: /Creator Pro is on\. Your \d+-month free trial ends on / })).toBeVisible({ timeout: 30_000 })
    await page.reload()

    // Owner (7 Dec): the lines (the ₹1 check, the UPI limit, the first real payment, the bank-account line), read as one text.
    const notice = /^Cashfree takes ₹1 now to check your auto-pay\. It’s refunded in 3–5 working days\.Your UPI app will show an auto-pay limit of up to ₹[\d,]+ per [\w ]+\. That’s the most that can ever be taken, not a charge\.Your first real payment of ₹[\d,]+ is taken on \d{1,2} [A-Z][a-z]{2} \d{4}\.Paying from a bank account\? There’s no ₹1 check\. Your bank takes a few working days to approve the auto-pay\. We’ll email you once it’s approved, and your first payment is taken after that\.$/
    // First setup: the ₹1 notice comes before Cashfree opens; the window is then closed without approving.
    await page.getByRole('button', { name: /^Set up auto-pay/ }).filter({ visible: true }).first().click()
    await expect(page.getByTestId('authorization-notice')).toHaveText(notice, { timeout: 30_000 })
    const abandoned = page.context().waitForEvent('page', { timeout: 60_000 })
    await page.getByRole('button', { name: 'Continue to Cashfree' }).click()
    await (await abandoned).close()
    const first = await one(
      `select id, status from public.subscription_checkouts where profile_id = $1 and plan_code = 'creator_pro' and provider_environment = 'sandbox'
        order by created_at desc limit 1`, [fixtures.memberId],
    )
    expect(first).toMatchObject({ status: 'created' })

    // The saved state after a reload: the notice, Check status, Reopen and Start again.
    await page.reload()
    await expect(page.getByText('Auto-pay setup not finished')).toBeVisible()
    await expect(page.getByTestId('pending-authorization-notice')).toHaveText(notice)
    await expect(page.getByRole('button', { name: /Check status/ })).toBeVisible()
    await expect(page.getByRole('button', { name: /Reopen Cashfree window/ })).toBeVisible()
    await page.getByRole('button', { name: /^Start again$/ }).click()
    await page.getByRole('button', { name: 'Yes, start again' }).click()
    await expect(page.getByText(/^The unfinished setup was cancelled\./)).toBeVisible({ timeout: 60_000 })
    expect(await one(`select status, provider_status from public.subscription_checkouts where id = $1`, [first.id]))
      .toMatchObject({ status: 'cancelled', provider_status: 'CANCELLED' })

    // Second setup, approved in Cashfree's sandbox.
    await page.reload()
    await page.getByRole('button', { name: /^Set up auto-pay/ }).filter({ visible: true }).first().click()
    await expect(page.getByTestId('authorization-notice')).toHaveText(notice, { timeout: 30_000 })
    const popup = page.context().waitForEvent('page', { timeout: 60_000 }).catch(() => null)
    await page.getByRole('button', { name: 'Continue to Cashfree' }).click()
    await popup
    await completeSandboxPayment(page, async () => Boolean(await one(
      `select 1 from public.subscription_checkouts c join public.account_subscriptions s on s.provider_subscription_id = c.provider_subscription_id
        where c.profile_id = $1 and c.plan_code = 'creator_pro' and c.status = 'active' and c.provider_environment = 'sandbox'
          and c.id <> $2 and c.starts_at is not null and s.billing_provider = 'cashfree' and s.status in ('active', 'trialing')`,
      [fixtures.memberId, first.id],
    )), 'creator-pro-trial')

    // Exactly one current plan, on the new mandate; the abandoned one is still cancelled.
    const plans = await db.query(
      `select provider_subscription_id from public.account_subscriptions where profile_id = $1 and plan_code = 'creator_pro'
        and status in ('trialing', 'active', 'past_due')`, [fixtures.memberId],
    )
    expect(plans.rows).toHaveLength(1)
    expect(await one(`select status from public.subscription_checkouts where id = $1`, [first.id])).toMatchObject({ status: 'cancelled' })
    console.log('SANDBOX_CHECKOUT_PAID item=creator_pro_trial_restart')
  })

  // Owner (1 Dec): a coupon checkout (TEST mode). 24 free months on Organization Pro: the member enters the code before
  // Cashfree, the price line and the ₹1 notice show the first charge two years ahead, and Cashfree must accept a first
  // charge that far in the future. Ends with one active mandate whose first charge and access run to the coupon's date.
  if (!runPro) console.log('SANDBOX_CHECKOUT_SKIPPED item=organization_pro_coupon reason=sandbox_subscriptions_not_enabled')
  if (runPro) await test.step('Organization Pro with a 24-free-months coupon', async () => {
    await page.goto(`/settings/billing/organizations/${fixtures.couponCompanyId}`)
    await page.getByRole('button', { name: 'Have a coupon code?' }).filter({ visible: true }).first().click()
    await page.getByLabel('Coupon code').fill(fixtures.couponCode)
    await page.getByRole('button', { name: 'Apply' }).click()
    await expect(page.getByText(/^24 extra months free: free until \d{1,2} [A-Z][a-z]{2} \d{4}, then ₹[\d,]+ per /)).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'Set up auto-pay · 24 extra months free' }).click()
    const contactPhone = page.getByLabel('Mobile number')
    if (await contactPhone.isVisible().catch(() => false)) {
      await contactPhone.fill('9000000001')
      await page.getByRole('button', { name: /continue|set up auto-pay/i }).first().click()
    }
    await expect(page.getByTestId('authorization-notice')).toHaveText(
      /^Cashfree takes ₹1 now to check your auto-pay\. It’s refunded in 3–5 working days\.Your UPI app will show an auto-pay limit of up to ₹[\d,]+ per [\w ]+\. That’s the most that can ever be taken, not a charge\.Your first real payment of ₹[\d,]+ is taken on \d{1,2} [A-Z][a-z]{2} \d{4}\.Paying from a bank account\? There’s no ₹1 check\. Your bank takes a few working days to approve the auto-pay\. We’ll email you once it’s approved, and your first payment is taken after that\.$/, { timeout: 30_000 },
    )
    // Cashfree accepted a first charge about two years ahead: the mandate was created with a session to open.
    const created = await one(
      `select c.id, c.starts_at, c.coupon_free_until, c.subscription_session_id is not null as has_session
         from public.subscription_checkouts c join public.plan_coupon_redemptions r on r.checkout_id = c.id
        where c.company_id = $1 and r.code = $2 and c.provider_environment = 'sandbox'`,
      [fixtures.couponCompanyId, fixtures.couponCode],
    )
    expect(created).toMatchObject({ has_session: true })
    const months = (Date.parse(created.coupon_free_until) - Date.now()) / (30.44 * 24 * 3600_000)
    expect(months).toBeGreaterThan(23.5)
    expect(new Date(created.starts_at).toISOString()).toBe(new Date(created.coupon_free_until).toISOString())
    const popup = page.context().waitForEvent('page', { timeout: 60_000 }).catch(() => null)
    await page.getByRole('button', { name: 'Continue to Cashfree' }).click()
    await popup
    await completeSandboxPayment(page, async () => Boolean(await one(
      `select 1 from public.subscription_checkouts c join public.account_subscriptions s on s.provider_subscription_id = c.provider_subscription_id
        where c.id = $1 and c.status = 'active' and s.status = 'active' and s.period_ends_at >= c.coupon_free_until`,
      [created.id],
    )), 'organization-pro-coupon')
    console.log(`SANDBOX_CHECKOUT_PAID item=organization_pro_coupon first_charge_months_ahead=${Math.round(months)}`)
  })

  // Plan coupons, Part B (owner 1 Dec): THE GATING CHECK. Part B is not merged or deployed until this step passes in
  // Cashfree's sandbox. A 20%-off-for-3-payments coupon: the checkout is 'merchant' on an ON_DEMAND plan with the ₹1
  // authorization, and after approval the billing job raises the first charge itself, at the discounted amount stored
  // on the checkout. Proves Cashfree accepts the ON_DEMAND plan, the ₹1 authorization and a merchant-raised charge.
  if (!runPro) console.log('SANDBOX_CHECKOUT_SKIPPED item=organization_pro_discount reason=sandbox_subscriptions_not_enabled')
  if (runPro) await test.step('Organization Pro with a 20%-off coupon: the first raised charge is the discounted amount (Part B gate)', async () => {
    await page.goto(`/settings/billing/organizations/${fixtures.discountCompanyId}`)
    await page.getByRole('button', { name: 'Have a coupon code?' }).filter({ visible: true }).first().click()
    await page.getByLabel('Coupon code').fill(fixtures.discountCouponCode)
    await page.getByRole('button', { name: 'Apply' }).click()
    await expect(page.getByText(/^20% off: ₹[\d,.]+ for your first 3 yearly payments, then ₹[\d,.]+ a year\.$/)).toBeVisible({ timeout: 30_000 })
    await page.getByRole('button', { name: 'Set up auto-pay · 20% off the first 3 yearly payments' }).click()
    const contactPhone = page.getByLabel('Mobile number')
    if (await contactPhone.isVisible().catch(() => false)) {
      await contactPhone.fill('9000000001')
      await page.getByRole('button', { name: /continue|set up auto-pay/i }).first().click()
    }
    await expect(page.getByTestId('authorization-notice')).toHaveText(
      /^Cashfree takes ₹1 now to check your auto-pay\. It’s refunded in 3–5 working days\.Your UPI app will show up to ₹[\d,]+ per [\w ]+ \(the full price\)\. We only take ₹[\d,.]+ for the first (?:payment|\d+ payments) and email you before each one\.Your first real payment of ₹[\d,.]+ is taken about a day after you approve auto-pay\.Paying from a bank account\? There’s no ₹1 check\. Your bank takes a few working days to approve the auto-pay\. We’ll email you once it’s approved, and your first payment is taken after that\.$/, { timeout: 30_000 },
    )
    // The discounted figure is stored once on the checkout: 20% off the plan price, rounded down to whole rupees.
    const created = await one(
      `select c.id, c.charge_mode, c.amount_minor, c.coupon_amount_minor, c.coupon_payments, c.subscription_session_id is not null as has_session
         from public.subscription_checkouts c join public.plan_coupon_redemptions r on r.checkout_id = c.id
        where c.company_id = $1 and r.code = $2 and c.provider_environment = 'sandbox'`,
      [fixtures.discountCompanyId, fixtures.discountCouponCode],
    )
    expect(created).toMatchObject({ charge_mode: 'merchant', coupon_payments: 3, has_session: true })
    expect(Number(created.coupon_amount_minor)).toBe(Math.floor((Number(created.amount_minor) * 80) / 10000) * 100)
    const popup = page.context().waitForEvent('page', { timeout: 60_000 }).catch(() => null)
    await page.getByRole('button', { name: 'Continue to Cashfree' }).click()
    await popup
    await completeSandboxPayment(page, async () => Boolean(await one(
      `select 1 from public.subscription_checkouts c join public.account_subscriptions s on s.provider_subscription_id = c.provider_subscription_id
        where c.id = $1 and c.status = 'active' and s.status = 'active' and c.next_charge_at is not null`,
      [created.id],
    )), 'organization-pro-discount')

    // The billing job (the same entry point the scheduler uses) raises the first charge at Cashfree.
    const job = await page.request.post('/api/billing/cashfree/jobs', { headers: { Authorization: `Bearer ${process.env.BILLING_JOBS_SECRET}` } })
    expect(job.status()).toBe(200)
    const firstCharge = await one(
      `select p.amount_minor, p.raw_status, p.cf_payment_id, p.status from public.subscription_payments p
        where p.checkout_id = $1 and p.payment_type = 'CHARGE' and p.provider_payment_id = 'sc' || replace($1::text, '-', '') || '1'`,
      [created.id],
    )
    expect(firstCharge, 'the job raised the first charge').not.toBeNull()
    expect(Number(firstCharge.amount_minor), 'the first raised charge is the discounted amount').toBe(Number(created.coupon_amount_minor))
    expect(firstCharge.raw_status, 'Cashfree accepted the raised charge').not.toMatch(/^(RAISING|RAISE_ERROR)$/)
    expect(firstCharge.cf_payment_id).toBeTruthy()
    console.log(`SANDBOX_CHECKOUT_PAID item=organization_pro_discount first_charge_minor=${firstCharge.amount_minor} plan_minor=${created.amount_minor}`)
  })

  expectNoViolations()
  console.log(`SANDBOX_CHECKOUT_RESULT course=paid event_ticket=paid organization_pro=${runPro ? 'active' : 'skipped'} creator_pro_trial_restart=${runPro ? 'active' : 'skipped'} organization_pro_coupon=${runPro ? 'active' : 'skipped'} organization_pro_discount=${runPro ? 'charged' : 'skipped'} csp_violations=0`)
})
