import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { sendSignupTestRunHeader } from './e2e-signup-test-run.mjs'
import { chooseSeafarerMaster } from './e2e-onboarding.mjs'

const siteUrl = process.env.SITE_URL
const phase = process.env.E2E_PHASE
const runId = process.env.GITHUB_RUN_ID
const courseTitle = process.env.E2E_COURSE_TITLE
const courseSlug = process.env.E2E_COURSE_SLUG
const feedback = process.env.E2E_FEEDBACK
const revisionFeedback = process.env.E2E_REVISION_FEEDBACK

const users = {
  mentor: {
    email: process.env.E2E_MENTOR_EMAIL,
    password: process.env.E2E_MENTOR_PASSWORD,
    fullName: process.env.E2E_MENTOR_NAME,
  },
  learner: {
    email: process.env.E2E_LEARNER_EMAIL,
    password: process.env.E2E_LEARNER_PASSWORD,
    fullName: process.env.E2E_LEARNER_NAME,
  },
}

assert.ok(siteUrl, 'SITE_URL is required')
assert.ok(runId, 'GITHUB_RUN_ID is required')
assert.ok(courseTitle && courseSlug && feedback && revisionFeedback, 'Course fixture metadata is required')
assert.ok([
  'signup',
  'onboarding',
  'learner-submit',
  'mentor-revision',
  'learner-resubmit',
  'mentor-pass',
  'learner-verify',
].includes(phase), 'Unsupported E2E_PHASE')
for (const [key, user] of Object.entries(users)) {
  assert.match(user.email ?? '', new RegExp(`^sea-n-shore-learning-review-e2e-[0-9]+-${key}@example\\.com$`))
  assert.ok((user.password ?? '').length >= 12)
  assert.ok(user.fullName)
}

const browser = await chromium.launch()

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

async function signInCompleted(page, user) {
  await page.goto(`${siteUrl}/auth/sign-in`, { waitUntil: 'networkidle' })
  await page.getByLabel('Email').fill(user.email)
  await page.getByLabel('Password', { exact: true }).fill(user.password)
  await page.getByRole('button', { name: 'Sign in' }).click()
  await page.waitForURL((url) => url.pathname === '/home', { timeout: 20_000 })
}

async function completeProfessional(user, suffix) {
  const context = await browser.newContext()
  const page = await context.newPage()
  await signInForOnboarding(page, user)
  await chooseSeafarerMaster(page, { organisation: 'Sea N Shore E2E' })
  const username = `lr-${suffix}-${runId}`
  assert.ok(username.length <= 30, `Disposable learning review username is too long: ${username}`)
  await page.locator('input[name="slug"]').fill(username)
  await expect(page.getByText('Username is available.', { exact: true })).toBeVisible({ timeout: 10_000 })
  const completeButton = page.getByRole('button', { name: 'Complete profile' })
  await expect(completeButton).toBeEnabled()
  await completeButton.click()
  await page.waitForURL((url) => url.pathname === '/home', { timeout: 20_000 })
  await context.close()
}

async function learnerSubmit() {
  const context = await browser.newContext()
  const page = await context.newPage()
  await signInCompleted(page, users.learner)

  await page.goto(`${siteUrl}/learn`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByText(courseTitle, { exact: true })).toHaveCount(0)
  console.log('Hidden E2E course is absent from public Learn discovery.')

  await page.goto(`${siteUrl}/learn/courses/${courseSlug}`, { waitUntil: 'networkidle' })
  await expect(page.getByRole('heading', { name: courseTitle })).toBeVisible()
  const enrollButton = page.getByRole('button', { name: 'Enroll free' })
  if (await enrollButton.isVisible()) await enrollButton.click()
  await expect(page.getByText('You are enrolled in this course.')).toBeVisible({ timeout: 20_000 })

  await page.goto(`${siteUrl}/learn/courses/${courseSlug}/learn`, { waitUntil: 'networkidle' })
  const lockedNext = page.getByRole('link', { name: /Unlocked after mentor pass/ })
  await expect(lockedNext).toContainText('Locked')
  await page.getByLabel('Your response').fill('E2E learner response with clear preparation evidence, controls and verification steps.')
  await page.getByRole('button', { name: 'Submit for review' }).click()
  await expect(page.getByText('Awaiting mentor review')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText(/Progress unlocks only after a passing grade/)).toBeVisible()
  await context.close()
}

async function openMentorPendingReview(page) {
  await page.goto(`${siteUrl}/learn/studio`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByRole('heading', { name: 'Mentor Studio' })).toBeVisible()
  await expect(page.getByText('Learner reviews', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: '1 learner submission needs your review' })).toBeVisible()
  console.log('Pending learner reviews verified via Mentor Studio learner review metric and banner.')
  await page.getByRole('link', { name: /Review assignments/ }).first().click()
  await page.waitForURL((url) => url.pathname === '/learn/studio/assignments', { timeout: 20_000 })
  await expect(page.getByText('1 awaiting review', { exact: true })).toBeVisible()

  const pendingCard = page.locator('article').filter({ hasText: courseTitle }).filter({ hasText: users.learner.fullName }).first()
  await expect(pendingCard).toContainText('E2E evidence assignment')
  await expect(pendingCard).toContainText('Pending')
  const reviewLink = pendingCard.getByRole('link', { name: `Review ${users.learner.fullName} submission` })
  await expect(reviewLink).toContainText('Review submission')
  await reviewLink.click()
  await expect(page.getByRole('heading', { name: 'E2E evidence assignment' })).toBeVisible()
}

async function mentorRequestRevision() {
  const context = await browser.newContext()
  const page = await context.newPage()
  await signInCompleted(page, users.mentor)
  await openMentorPendingReview(page)

  await expect(page.getByText('Explain how you would verify safe preparation before starting the task. Include clear evidence and controls.')).toBeVisible()
  await expect(page.getByText('E2E learner response with clear preparation evidence, controls and verification steps.')).toBeVisible()
  await page.getByLabel('Score / 100').fill('50')
  await page.getByLabel('Feedback').fill(revisionFeedback)
  await page.getByRole('button', { name: 'Needs revision' }).click()
  await expect(page.getByText('Published grade')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('Needs revision', { exact: true }).first()).toBeVisible()
  await expect(page.getByText(revisionFeedback, { exact: true })).toBeVisible()

  await page.goto(`${siteUrl}/learn/studio/assignments`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByText('0 awaiting review', { exact: true })).toBeVisible()
  await context.close()
}

async function learnerResubmit() {
  const context = await browser.newContext()
  const page = await context.newPage()
  await signInCompleted(page, users.learner)
  await page.goto(`${siteUrl}/learn/courses/${courseSlug}/learn`, { waitUntil: 'networkidle' })

  const assignmentLink = page.getByRole('link', { name: /E2E evidence assignment/ })
  await assignmentLink.click()
  await expect(page.getByText('Revision required')).toBeVisible()
  await expect(page.getByText(`Mentor feedback: ${revisionFeedback}`, { exact: true })).toBeVisible()
  await expect(page.getByText('1 attempt remaining', { exact: true })).toBeVisible()

  const lockedNext = page.getByRole('link', { name: /Unlocked after mentor pass/ })
  await expect(lockedNext).toContainText('Locked')

  await page.getByLabel('Revised response').fill('E2E revised learner response with stronger controls, evidence and verification steps.')
  await page.getByRole('button', { name: 'Submit revision' }).click()
  await expect(page.getByText('Awaiting mentor review')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('Attempt history', { exact: true })).toBeVisible()
  await expect(page.getByText('Attempt 1', { exact: true })).toBeVisible()
  await expect(page.getByText('Not passed · 50%', { exact: true })).toBeVisible()
  await expect(page.getByText('Attempt 2', { exact: true })).toBeVisible()
  await expect(page.getByText('Awaiting review', { exact: true })).toBeVisible()
  await expect(lockedNext).toContainText('Locked')
  await context.close()
}

async function mentorPassRevision() {
  const context = await browser.newContext()
  const page = await context.newPage()
  await signInCompleted(page, users.mentor)
  await openMentorPendingReview(page)

  await expect(page.getByText(/Attempt 2 · Submitted/)).toBeVisible()
  await expect(page.getByText('E2E revised learner response with stronger controls, evidence and verification steps.')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Previous attempts' })).toBeVisible()
  await expect(page.getByText(/Attempt 1 ·/)).toBeVisible()
  await expect(page.getByText(`Mentor feedback: ${revisionFeedback}`, { exact: true })).toBeVisible()

  await page.getByLabel('Score / 100').fill('85')
  await page.getByLabel('Feedback').fill(feedback)
  await page.getByRole('button', { name: 'Pass' }).click()
  await expect(page.getByText('Published grade')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('Passed', { exact: true }).first()).toBeVisible()
  await expect(page.getByText(feedback, { exact: true })).toBeVisible()

  await page.goto(`${siteUrl}/learn/studio/assignments`, { waitUntil: 'domcontentloaded' })
  await expect(page.getByText('0 awaiting review', { exact: true })).toBeVisible()
  await context.close()
}

async function learnerVerify() {
  const context = await browser.newContext()
  const page = await context.newPage()
  await signInCompleted(page, users.learner)
  await page.goto(`${siteUrl}/learn/courses/${courseSlug}/learn`, { waitUntil: 'networkidle' })

  const assignmentLink = page.getByRole('link', { name: /E2E evidence assignment/ })
  await assignmentLink.click()
  await expect(page.getByText('Assignment passed and material completed.')).toBeVisible()
  await expect(page.getByText(`Mentor feedback: ${feedback}`, { exact: true })).toBeVisible()
  await expect(page.getByText('Attempt history', { exact: true })).toBeVisible()
  await expect(page.getByText('Not passed · 50%', { exact: true })).toBeVisible()
  await expect(page.getByText('Passed · 85%', { exact: true })).toBeVisible()

  const unlockedNext = page.getByRole('link', { name: /Unlocked after mentor pass/ })
  await expect(unlockedNext).not.toContainText('Locked')
  await unlockedNext.click()
  await expect(page.getByRole('heading', { name: 'Unlocked after mentor pass' })).toBeVisible()
  console.log('Unlocked after mentor pass')
  await context.close()
}

try {
  if (phase === 'signup') {
    await signUp(users.mentor)
    await signUp(users.learner)
  } else if (phase === 'onboarding') {
    await completeProfessional(users.mentor, 'mentor')
    await completeProfessional(users.learner, 'learner')
  } else if (phase === 'learner-submit') {
    await learnerSubmit()
  } else if (phase === 'mentor-revision') {
    await mentorRequestRevision()
  } else if (phase === 'learner-resubmit') {
    await learnerResubmit()
  } else if (phase === 'mentor-pass') {
    await mentorPassRevision()
  } else if (phase === 'learner-verify') {
    await learnerVerify()
  }
} finally {
  await browser.close()
}
