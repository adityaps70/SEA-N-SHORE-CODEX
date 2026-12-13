/**
 * Mobile app: the pool's "mobile" app client (AWS_COGNITO_MOBILE_CLIENT_ID, set up by Architecture: no client secret,
 * refresh token rotation on). Refresh tokens belong to the client that issued them, so the app never uses the
 * website's client. Until the value is set, the app's sign-in routes answer 503 `not_available`.
 */
export function mobileCognitoClientId(environment: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const value = environment.AWS_COGNITO_MOBILE_CLIENT_ID?.trim()
  return value && /^[A-Za-z0-9]{10,128}$/.test(value) ? value : null
}
