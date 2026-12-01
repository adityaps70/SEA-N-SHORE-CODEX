import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { sendSignupTestRunHeader } from './e2e-signup-test-run.mjs'
import AxeBuilder from '@axe-core/playwright'
import { stayOnSite } from './e2e-site-host.mjs'

const siteUrl = process.env.SITE_URL
const phase = process.env.E2E_PHASE
const runId = process.env.GITHUB_RUN_ID
const SIGNUP_THROTTLE_MESSAGE = 'Too many sign-up requests. Please wait a moment and try again.'
const SIGNUP_LIMIT_MESSAGE = 'Sign-up attempt limit reached. Please try again later.'
const SIGNUP_DELIVERY_LIMIT_MESSAGE = 'Email confirmation is temporarily unavailable. Continue with mobile number below, or try email sign-up later.'
const SIGNUP_THROTTLE_RETRY_DELAYS_MS = [15_000, 30_000, 60_000]
const SIGNUP_INTER_USER_DELAY_MS = 15_000

const personaSpecs = [
  {
    key: 'other',
    mobile: true,
    label: 'Other',
    intent: 'Host events',
    fields: [
      ['Location', 'Chennai'],
      [/^Occupation \/ role/, 'Maritime technology supporter'],
    ],
    absent: ['Department', 'Current or most recent rank'],
  },
  {
    key: 'seafarer',
    label: 'Seafarer',
    intent: 'Find jobs',
    fields: [
      ['Location', 'Mumbai'],
      ['Current / last organisation', 'E2E Shipping'],
    ],
    // Round 12: Department → Rank pickers, never a typed rank.
    selects: [
      ['Department', 'deck_officers'],
      ['Current or most recent rank', 'master'],
    ],
    rankDisabledUntilDepartment: 'Current or most recent rank',
    verifyUsernameLifecycle: true,
  },
  {
    key: 'shore',
    label: 'Shore Professional',
    intent: 'Network',
    fields: [
      ['Location', 'Singapore'],
      ['Current organisation', 'E2E Shore'],
    ],
    selects: [
      ['Department (function)', 'technical_fleet'],
      ['Role', 'marine_superintendent'],
    ],
    absent: ['Current role / designation'],
  },
  {
    key: 'recruiter',
    label: 'Recruiter / HR',
    intent: 'Hire people',
    fields: [
      ['Location', 'Mumbai'],
      ['Current organisation', 'E2E Manning'],
    ],
    selects: [
      ['Role', 'hr_crewing_manager'],
    ],
    absent: ['Role / designation'],
  },
  {
    key: 'trainer',
    label: 'Trainer / Instructor',
    intent: 'Teach',
    fields: [
      ['Location', 'Kochi'],
      ['Training specialization', 'SIRE 2.0'],
      ['Organisation / institute', 'E2E Academy'],
    ],
    selects: [
      ['Role', 'simulator_instructor'],
    ],
  },
  {
    key: 'student',
    mobile: true,
    label: 'Student / Cadet',
    intent: 'Learn',
    fields: [
      ['Location', 'Pune'],
      ['Institute / academy', 'E2E Maritime Institute'],
    ],
    // The target job role is suggested from the stage: Deck Cadet → Third Officer.
    selects: [
      ['Current stage', 'deck_cadet'],
    ],
    expectValues: [
      ['Target department', 'deck_officers'],
      ['Target job role (rank / role)', 'third_officer'],
    ],
    absent: ['Current or most recent rank'],
  },
  {
    key: 'family',
    mobile: true,
    label: 'Seafarer Family',
    intent: 'Community',
    fields: [
      ['Location', 'Goa'],
      ['Relationship to the maritime community', 'Spouse / partner'],
    ],
    absent: ['Department', 'Current or most recent rank'],
  },
  {
    key: 'enthusiast',
    mobile: true,
    label: 'Maritime Enthusiast',
    intent: 'Attend events',
    fields: [
      ['Location', 'Visakhapatnam'],
      [/^Occupation \/ role/, 'Web developer'],
    ],
    // A Maritime Enthusiast gets only an occupation, and is not matched or allowed to apply on sea jobs.
    absent: ['Department', 'Department (function)', 'Current or most recent rank', 'Role'],
    verifySeaJobGate: true,
  },
]

const personaMarkers = {
  seafarer: 'ONBOARDING_E2E_PERSONA_SEAFARER_VERIFIED=true',
  shore: 'ONBOARDING_E2E_PERSONA_SHORE_VERIFIED=true',
  recruiter: 'ONBOARDING_E2E_PERSONA_RECRUITER_VERIFIED=true',
  trainer: 'ONBOARDING_E2E_PERSONA_TRAINER_VERIFIED=true',
  student: 'ONBOARDING_E2E_PERSONA_STUDENT_VERIFIED=true',
  family: 'ONBOARDING_E2E_PERSONA_FAMILY_VERIFIED=true',
  enthusiast: 'ONBOARDING_E2E_PERSONA_ENTHUSIAST_VERIFIED=true',
  other: 'ONBOARDING_E2E_PERSONA_OTHER_VERIFIED=true',
}

const users = personaSpecs.map((spec) => {
  const prefix = 'E2E_' + spec.key.toUpperCase()
  return {
    ...spec,
    email: process.env[prefix + '_EMAIL'],
    password: process.env[prefix + '_PASSWORD'],
    fullName: process.env[prefix + '_NAME'],
  }
})

assert.ok(siteUrl, 'SITE_URL is required')
assert.match(runId ?? '', /^\d+$/, 'GITHUB_RUN_ID is required')
assert.ok(['signup', 'journeys', 'seajob'].includes(phase), 'E2E_PHASE must be signup, journeys or seajob')
const tempSeaJobId = process.env.E2E_TEMP_SEA_JOB_ID
if (phase === 'seajob') assert.match(tempSeaJobId ?? '', /^[0-9a-f-]{36}$/, 'E2E_TEMP_SEA_JOB_ID is required for the sea job phase')
for (const user of users) {
  const emailPattern = new RegExp('^sea-n-shore-e2e-[0-9]+-' + user.key + '@example\\.com$')
  assert.match(user.email ?? '', emailPattern)
  assert.ok((user.password ?? '').length >= 12)
  assert.ok(user.fullName)
}

function e2eUsername(kind) {
  const value = 'e2e-' + kind + '-' + runId
  assert.ok(value.length <= 30, 'Disposable username is too long: ' + value)
  return value
}

function usernameInput(page) {
  return page.locator('input[name="slug"]')
}

const browser = await chromium.launch()
const assertStayedOnSite = stayOnSite(browser, siteUrl)

async function verifyAccessibility(page, label) {
  const results = await new AxeBuilder({ page }).analyze()
  const blocking = results.violations
    .filter((violation) => violation.impact === 'critical' || violation.impact === 'serious')
    .map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      targets: violation.nodes.slice(0, 3).flatMap((node) => node.target),
    }))

  assert.deepEqual(blocking, [], label + ' has serious or critical accessibility violations')
  console.log('ONBOARDING_E2E_ACCESSIBILITY_VERIFIED=true')
}

async function verifyMobileLayout(page, label) {
  const dimensions = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }))
  assert.ok(
    dimensions.scrollWidth <= dimensions.clientWidth + 1,
    label + ' onboarding overflows horizontally: ' + JSON.stringify(dimensions),
  )
  console.log('ONBOARDING_E2E_MOBILE_LAYOUT_VERIFIED=true')
}

async function signUp(user) {
  const context = await browser.newContext()
  // Our CI runs only: the secret test-run header (GitHub secret SIGNUP_TEST_RUN_KEY), to this site only.
  await sendSignupTestRunHeader(context, siteUrl)
  const page = await context.newPage()
  const postObservations = []
  const requestFailures = []
  const consoleErrors = []
  const startedAt = Date.now()

  page.on('response', (response) => {
    const request = response.request()
    if (request.method() === 'POST' && response.url().startsWith(siteUrl)) {
      postObservations.push({ status: response.status(), url: response.url(), elapsedMs: Date.now() - startedAt })
    }
  })
  page.on('requestfailed', (request) => {
    if (request.url().startsWith(siteUrl)) {
      requestFailures.push({ method: request.method(), url: request.url(), failure: request.failure()?.errorText ?? 'unknown' })
    }
  })
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 500))
  })

  try {
    for (let attempt = 0; attempt <= SIGNUP_THROTTLE_RETRY_DELAYS_MS.length; attempt += 1) {
      await page.goto(siteUrl + '/auth/sign-up', { waitUntil: 'networkidle' })
      await page.getByLabel('Full name', { exact: true }).fill(user.fullName)
      await page.getByLabel('Email', { exact: true }).fill(user.email)
      await page.getByLabel('Password', { exact: true }).fill(user.password)
      await page.getByRole('button', { name: 'Create account', exact: true }).click()

      const authError = page.locator('p[role="alert"]')
      const authStatus = page.locator('p[role="status"]')
      const outcome = await Promise.race([
        page.waitForURL((url) => url.pathname === '/auth/sign-up' && url.searchParams.get('confirm') === '1', { timeout: 30_000 }).then(() => ({ kind: 'confirm' })),
        authError.waitFor({ state: 'visible', timeout: 30_000 }).then(async () => ({ kind: 'error', text: await authError.innerText() })),
        authStatus.waitFor({ state: 'visible', timeout: 30_000 }).then(async () => ({ kind: 'status', text: await authStatus.innerText() })),
      ]).catch(() => null)

      if (outcome?.kind === 'confirm') {
        await expect(page.getByRole('heading', { name: 'Confirm your email' })).toBeVisible()
        return 'confirmed'
      }

      const safeText = outcome?.text?.trim() || 'no rendered auth status'
      const retryDelay = SIGNUP_THROTTLE_RETRY_DELAYS_MS[attempt]
      if (outcome?.kind === 'error' && safeText === SIGNUP_LIMIT_MESSAGE) {
        console.log('ONBOARDING_E2E_PUBLIC_SIGNUP_LIMIT_EXCEEDED=true')
        throw new Error('Cognito sign-up attempt limit is currently exceeded.')
      }
      if (outcome?.kind === 'error' && safeText === SIGNUP_DELIVERY_LIMIT_MESSAGE) {
        console.log('ONBOARDING_E2E_PUBLIC_SIGNUP_DELIVERY_DEFERRED=' + user.key)
        return 'delivery-deferred'
      }
      if (outcome?.kind === 'error' && safeText === SIGNUP_THROTTLE_MESSAGE) {
        if (retryDelay !== undefined) {
          console.log('ONBOARDING_E2E_SIGNUP_THROTTLE_RETRY=' + (attempt + 1))
          await page.waitForTimeout(retryDelay)
          continue
        }
        console.log('ONBOARDING_E2E_PUBLIC_SIGNUP_THROTTLED=true')
        throw new Error('Public sign-up remained throttled after bounded retries.')
      }

      const posts = postObservations.length ? JSON.stringify(postObservations) : 'none'
      const failures = requestFailures.length ? JSON.stringify(requestFailures) : 'none'
      const consoles = consoleErrors.length ? JSON.stringify(consoleErrors) : 'none'
      throw new Error('Public sign-up did not reach confirmation. path=' + new URL(page.url()).pathname + ' state=' + (outcome?.kind ?? 'timeout') + ' text=' + safeText + ' posts=' + posts + ' requestFailures=' + failures + ' consoleErrors=' + consoles)
    }
  } finally {
    await context.close()
  }
}

async function signIn(page, user) {
  await page.goto(siteUrl + '/auth/sign-in', { waitUntil: 'networkidle' })
  await page.getByLabel('Email', { exact: true }).fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL((url) => url.pathname === '/onboarding', { timeout: 20_000 })
  // The intro heading is hidden on phones (Round 8 mobile layout); the identity step is on every viewport.
  await expect(page.getByRole('group', { name: 'Which best describes you?' })).toBeVisible()
}

/** Signs in a persona that finished onboarding earlier in this run; it lands on Home. */
async function signInOnboarded(page, user) {
  await page.goto(siteUrl + '/auth/sign-in', { waitUntil: 'networkidle' })
  await page.getByLabel('Email', { exact: true }).fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.waitForURL((url) => url.pathname === '/home', { timeout: 20_000 })
}

async function expectUsernameAvailable(page, username) {
  await usernameInput(page).fill(username)
  await expect(page.getByText('Username is available.', { exact: true })).toBeVisible({ timeout: 10_000 })
}

async function expectPublicProfileUrl(page, username, fullName) {
  const response = await page.goto(siteUrl + '/people/' + username, { waitUntil: 'domcontentloaded' })
  assert.equal(response?.status(), 200, 'Expected /people/' + username + ' to resolve successfully')
  // The profile's h1 (the same name also sits in the mobile page bar, hidden at desktop width).
  await expect(page.getByRole('heading', { level: 1, name: fullName, exact: true })).toBeVisible()
  await expect(page.getByRole('main').getByText('@' + username, { exact: true }).first()).toBeVisible()
}

async function verifyExistingLegacyProfileUrl(page) {
  await page.goto(siteUrl + '/network', { waitUntil: 'networkidle' })
  const hrefs = await page.locator('a[href^="/people/"]').evaluateAll((anchors) => anchors
    .map((anchor) => anchor.getAttribute('href'))
    .filter((href) => typeof href === 'string'))
  const legacyHref = [...new Set(hrefs)].find((href) => {
    const slug = href.slice('/people/'.length).split(/[?#]/, 1)[0]
    return slug && !slug.startsWith('e2e-')
  })
  assert.ok(legacyHref, 'Expected at least one existing non-E2E profile URL on the live network page')

  const response = await page.goto(siteUrl + legacyHref, { waitUntil: 'domcontentloaded' })
  assert.equal(response?.status(), 200, 'Existing pre-E2E profile URL should continue to resolve')
  await expect(page.locator('main')).toBeVisible()
  console.log('ONBOARDING_E2E_LEGACY_PROFILE_URL_VERIFIED=true')
}

// An invalid, reserved or taken username also offers the generated one ("If you continue, we'll
// use @…"), so these hints are matched from their start rather than exactly.
function hintStartingWith(page, text) {
  return page.getByText(new RegExp('^' + text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
}

async function verifyUsernameBeforeCompletion(page, takenUsername, initialUsername) {
  const usernameField = usernameInput(page)

  await usernameField.fill('Bad Slug!!')
  await expect(hintStartingWith(page, 'Use letters, numbers, dots, underscores, or hyphens; start and end with a letter or number.')).toBeVisible()

  await usernameField.fill('admin')
  await expect(hintStartingWith(page, 'That username is reserved.')).toBeVisible()
  console.log('ONBOARDING_E2E_USERNAME_RESERVED_VERIFIED=true')

  await usernameField.fill(takenUsername)
  await expect(hintStartingWith(page, 'That username is already taken.')).toBeVisible({ timeout: 10_000 })

  await usernameField.fill('E2E-Seafarer-' + runId)
  await expect(usernameField).toHaveValue(initialUsername)
  console.log('ONBOARDING_E2E_USERNAME_LOWERCASE_VERIFIED=true')
  await expect(page.getByText('Checking username…', { exact: true })).toBeVisible()
  console.log('ONBOARDING_E2E_USERNAME_CHECKING_GUARD_VERIFIED=true')
  await expect(page.getByText('Username is available.', { exact: true })).toBeVisible({ timeout: 10_000 })
  console.log('ONBOARDING_E2E_USERNAME_AVAILABILITY_VERIFIED=true')
}

async function verifyUsernameEditLifecycle(page, user, initialUsername, takenUsername) {
  const firstChangedUsername = e2eUsername('sea1')
  const secondChangedUsername = e2eUsername('sea2')
  const blockedThirdUsername = e2eUsername('sea3')

  await page.goto(siteUrl + '/profile/edit', { waitUntil: 'networkidle' })
  await expect(page.getByRole('heading', { name: 'Edit profile' })).toBeVisible()
  await expect(page.getByText('Username changes remaining: 2 of 2.', { exact: true })).toBeVisible()
  await expect(usernameInput(page)).toHaveValue(initialUsername)
  await expect(page.getByText('This is your current username.', { exact: true })).toBeVisible()
  console.log('ONBOARDING_E2E_USERNAME_CURRENT_VERIFIED=true')
  console.log('ONBOARDING_E2E_USERNAME_INITIAL_BUDGET_VERIFIED=true')

  const about = page.getByLabel('About')
  if (await about.count()) {
    await about.fill('Disposable onboarding E2E profile used to verify username protections.')
  }
  const rank = page.getByLabel('Rank', { exact: true })
  if (await rank.count()) await rank.fill('Chief Engineer')

  const editUsername = usernameInput(page)
  const saveButton = page.getByRole('button', { name: 'Save changes' })

  await editUsername.fill('Bad Slug!!')
  await expect(page.getByText('Use letters, numbers, dots, underscores, or hyphens; start and end with a letter or number.', { exact: true })).toBeVisible()

  await editUsername.fill('admin')
  await expect(page.getByText('That username is reserved.', { exact: true })).toBeVisible()

  await editUsername.fill(takenUsername)
  await expect(page.getByText('That username is already taken.', { exact: true })).toBeVisible({ timeout: 10_000 })

  await expectUsernameAvailable(page, firstChangedUsername)
  await saveButton.click()
  await page.waitForURL((url) => url.pathname === '/profile', { timeout: 20_000 })
  await expect(page.getByText('@' + firstChangedUsername, { exact: true })).toBeVisible()
  await expectPublicProfileUrl(page, firstChangedUsername, user.fullName)

  await page.goto(siteUrl + '/profile/edit', { waitUntil: 'networkidle' })
  await expect(page.getByText('Username changes remaining: 1 of 2.', { exact: true })).toBeVisible()
  await expect(usernameInput(page)).toHaveValue(firstChangedUsername)
  await expect(page.getByText('This is your current username.', { exact: true })).toBeVisible()
  await expectUsernameAvailable(page, secondChangedUsername)
  await page.getByRole('button', { name: 'Save changes' }).click()
  await page.waitForURL((url) => url.pathname === '/profile', { timeout: 20_000 })
  await expect(page.getByText('@' + secondChangedUsername, { exact: true })).toBeVisible()
  await expectPublicProfileUrl(page, secondChangedUsername, user.fullName)
  console.log('ONBOARDING_E2E_USERNAME_PUBLIC_URL_VERIFIED=true')

  await page.goto(siteUrl + '/profile/edit', { waitUntil: 'networkidle' })
  await expect(page.getByText('Username changes remaining: 0 of 2.', { exact: true })).toBeVisible()
  await expect(page.getByText('Your username is locked because both username changes have been used.', { exact: true })).toBeVisible()
  const lockedUsername = usernameInput(page)
  await expect(lockedUsername).toHaveValue(secondChangedUsername)
  await expect(lockedUsername).not.toBeEditable()

  await lockedUsername.evaluate((element) => element.removeAttribute('readonly'))
  await lockedUsername.fill(blockedThirdUsername)
  const thirdChangeResponse = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().startsWith(siteUrl),
    { timeout: 20_000 },
  )
  await page.getByRole('button', { name: 'Save changes' }).click()
  await thirdChangeResponse
  // A saved profile redirects to /profile; the refused change stays on the edit page. Since hotfix P2 (c9bbed5e) the
  // edit form keeps what was typed after a refused save, so the field may still show the forced value: the server's
  // record is what counts, read back below after a reload.
  await expect(page).toHaveURL((url) => url.pathname === '/profile/edit')

  await page.reload({ waitUntil: 'domcontentloaded' })
  await expect(usernameInput(page)).toHaveValue(secondChangedUsername)
  await expect(usernameInput(page)).not.toBeEditable()
  await expect(page.getByText('Username changes remaining: 0 of 2.', { exact: true })).toBeVisible()
  await expect(page.getByText('Your username is locked because both username changes have been used.', { exact: true })).toBeVisible()
  const blockedProfile = await page.goto(siteUrl + '/people/' + blockedThirdUsername, { waitUntil: 'domcontentloaded' })
  assert.equal(blockedProfile?.status(), 404, 'The refused third username must not resolve to a public profile')
  await expectPublicProfileUrl(page, secondChangedUsername, user.fullName)
  console.log('ONBOARDING_E2E_USERNAME_THIRD_CHANGE_BLOCKED=true')
  console.log('ONBOARDING_E2E_USERNAME_LIMIT_AUDIT_VERIFIED=true')
}

/**
 * Round 12: a Maritime Enthusiast sees no match % on sea jobs, and a sea job with a minimum match
 * refuses them with the seafarer message instead of an Apply button.
 */
async function verifySeaJobGate(page) {
  // Newest first: the temporary job (not urgent, no verified company) is then on the first page, whatever else is listed.
  await page.goto(siteUrl + '/jobs?mode=sea&sort=recent', { waitUntil: 'networkidle' })
  const body = await page.locator('main').innerText()
  assert.doesNotMatch(body, /(Partial|Good|Strong) match · \d+%|\d+% match/, 'A Maritime Enthusiast must not see a match % on sea jobs')
  console.log('ONBOARDING_E2E_ENTHUSIAST_NO_SEA_MATCH_VERIFIED=true')

  // The temporary sea job this run created (minimum match 70) must be listed, and must refuse.
  const jobHref = '/jobs/' + tempSeaJobId
  // Job cards link with a source tag (/jobs/<id>?src=jobs), so compare the path only.
  const hrefs = await page.locator('a[href^="/jobs/"]').evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute('href')))
  const paths = hrefs.map((href) => (href ?? '').split(/[?#]/, 1)[0])
  assert.ok(paths.includes(jobHref), 'Expected the temporary sea job in the sea jobs list')

  await page.goto(siteUrl + jobHref, { waitUntil: 'networkidle' })
  await expect(page.getByText('Sea-going role. Your profile type is Maritime Enthusiast.', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('This role is for seafarers. Update your profile type if this is wrong.', { exact: true }).first()).toBeVisible()
  await expect(page.getByRole('button', { name: /^(Easy Apply|Apply now)$/ })).toHaveCount(0)
  console.log('ONBOARDING_E2E_ENTHUSIAST_SEA_JOB_REFUSED_VERIFIED=true')
}

async function completePersona(user, takenUsername) {
  const context = await browser.newContext(user.mobile ? { viewport: { width: 390, height: 844 } } : {})
  const page = await context.newPage()
  await signIn(page, user)

  const personaButton = page.getByRole('button', {
    name: user.label,
    exact: true,
  })
  await personaButton.click()
  await expect(personaButton).toHaveAttribute('aria-pressed', 'true')
  // Phones walk through onboarding one step at a time (round 8): Continue shows the next step.
  if (user.mobile) await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(page.getByText('What are you here to do?', { exact: true })).toBeVisible()

  const intentButton = page.getByRole('button', { name: user.intent, exact: true })
  await intentButton.click()
  await expect(intentButton).toHaveAttribute('aria-pressed', 'true')
  if (user.mobile) await page.getByRole('button', { name: 'Continue', exact: true }).click()

  for (const [label, value] of user.fields) {
    await page.getByLabel(label, { exact: typeof label === 'string' }).fill(value)
  }
  for (const label of user.absent ?? []) {
    await expect(page.getByLabel(label, { exact: true })).toHaveCount(0)
  }
  if (user.rankDisabledUntilDepartment) {
    await expect(page.getByLabel(user.rankDisabledUntilDepartment, { exact: true })).toBeDisabled()
    console.log('ONBOARDING_E2E_RANK_WAITS_FOR_DEPARTMENT_VERIFIED=true')
  }
  for (const [label, value] of user.selects ?? []) {
    await page.getByLabel(label, { exact: true }).selectOption(value)
  }
  for (const [label, value] of user.expectValues ?? []) {
    await expect(page.getByLabel(label, { exact: true })).toHaveValue(value)
  }
  if (user.selects || user.absent) console.log('ONBOARDING_E2E_ROLE_PICKERS_VERIFIED=' + user.key)

  await verifyAccessibility(page, user.label)
  if (user.mobile) await verifyMobileLayout(page, user.label)

  const username = e2eUsername(user.key)
  if (user.verifyUsernameLifecycle) {
    assert.ok(takenUsername, 'Seafarer journey requires an already-used E2E username')
    await verifyUsernameBeforeCompletion(page, takenUsername, username)
  } else {
    await expectUsernameAvailable(page, username)
  }

  await page.getByRole('button', { name: 'Complete profile' }).click()
  await page.waitForURL((url) => url.pathname === '/home', { timeout: 20_000 })

  await page.goto(siteUrl + '/profile', { waitUntil: 'domcontentloaded' })
  await expect(page.getByText(user.fullName, { exact: true }).first()).toBeVisible()
  await expect(page.getByText('@' + username, { exact: true })).toBeVisible()

  if (user.verifyUsernameLifecycle) {
    await verifyExistingLegacyProfileUrl(page)
    await verifyUsernameEditLifecycle(page, user, username, takenUsername)
  }
  // The sea job gate runs in its own phase, once the temporary sea job exists (see the workflow).

  console.log(personaMarkers[user.key])
  await context.close()
  return username
}

try {
  if (phase === 'signup') {
    for (const [index, user] of users.entries()) {
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, SIGNUP_INTER_USER_DELAY_MS))
      const signupOutcome = await signUp(user)
      assert.ok(['confirmed', 'delivery-deferred'].includes(signupOutcome))
      if (signupOutcome === 'confirmed') {
        console.log('ONBOARDING_E2E_PUBLIC_SIGNUP_USER_VERIFIED=' + user.key)
      }
    }
    console.log('ONBOARDING_E2E_PUBLIC_SIGNUP_VERIFIED=true')
  } else if (phase === 'seajob') {
    const enthusiast = users.find((user) => user.verifySeaJobGate)
    assert.ok(enthusiast)
    const context = await browser.newContext(enthusiast.mobile ? { viewport: { width: 390, height: 844 } } : {})
    const page = await context.newPage()
    await signInOnboarded(page, enthusiast)
    await verifySeaJobGate(page)
    await context.close()
  } else {
    const other = users.find((user) => user.key === 'other')
    assert.ok(other)
    const takenUsername = await completePersona(other)

    const seafarer = users.find((user) => user.key === 'seafarer')
    assert.ok(seafarer)
    await completePersona(seafarer, takenUsername)

    for (const user of users) {
      if (user.key === 'other' || user.key === 'seafarer') continue
      await completePersona(user)
    }
    console.log('ONBOARDING_E2E_ALL_PERSONAS_VERIFIED=true')
  }
  assertStayedOnSite()
} finally {
  await browser.close()
}
