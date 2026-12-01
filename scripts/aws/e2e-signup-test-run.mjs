// Sign-up protection (owner, 1 Dec): the app skips its sign-up bot check and name rule only for a request carrying the
// secret x-sns-test-run header together with an @example.com address (src/features/auth/signup-gate.ts). Our staging
// E2Es sign up through the public UI, so their sign-up browser context sends that header when the workflow passes the
// GitHub Actions secret SIGNUP_TEST_RUN_KEY; without it nothing is sent and the run behaves like any visitor.
// The header goes only to the site's own origin: never to Cloudflare or any other host (where a custom header would
// also force a CORS preflight). The key is never printed.
export const TEST_RUN_HEADER = 'x-sns-test-run'

/** Adds the test-run header to every same-origin request of this context. Returns whether it was added. */
export async function sendSignupTestRunHeader(context, siteUrl, key = process.env.SIGNUP_TEST_RUN_KEY) {
  const value = typeof key === 'string' ? key.trim() : ''
  if (!value) return false
  const origin = new URL(siteUrl).origin
  await context.route(
    (url) => url.origin === origin,
    (route) => route.continue({ headers: { ...route.request().headers(), [TEST_RUN_HEADER]: value } }),
  )
  return true
}
