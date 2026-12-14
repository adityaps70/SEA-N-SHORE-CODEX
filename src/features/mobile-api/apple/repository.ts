/**
 * Sign in with Apple: public.apple_sign_ins (migration 0123, statement 6). One row per Apple user: the Cognito
 * user it signs in as, and Apple's refresh token, encrypted (token-vault.ts), for the revocation Apple requires
 * when the account is deleted. Before 0123 has run, `ready()` is false and Apple sign-in answers `not_available`.
 */
type Query = (text: string, values?: unknown[]) => Promise<Array<Record<string, unknown>>>

export function createAppleSignInRepository(input: { query: Query }) {
  let ready = false

  return {
    async ready(): Promise<boolean> {
      if (ready) return true
      const result = await input.query(`select to_regclass('public.apple_sign_ins') is not null as ready`)
      ready = result[0]?.ready === true
      return ready
    },

    async findUsername(subject: string): Promise<string | null> {
      const result = await input.query(
        `select cognito_username from public.apple_sign_ins where apple_subject = $1`,
        [subject],
      )
      const username = result[0]?.cognito_username
      return typeof username === 'string' ? username : null
    },

    /** Records the sign-in; the newest refresh token replaces the old one (Apple keeps one per app and user). */
    async save(row: { subject: string; username: string; refreshTokenCiphertext: string }): Promise<void> {
      await input.query(
        `insert into public.apple_sign_ins (apple_subject, cognito_username, refresh_token_ciphertext)
         values ($1, $2, $3)
         on conflict (apple_subject) do update
           set cognito_username = excluded.cognito_username,
               refresh_token_ciphertext = excluded.refresh_token_ciphertext,
               updated_at = now()`,
        [row.subject, row.username, row.refreshTokenCiphertext],
      )
    },
  }
}

export type AppleSignInRepository = ReturnType<typeof createAppleSignInRepository>
