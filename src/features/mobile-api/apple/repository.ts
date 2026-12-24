/**
 * Sign in with Apple: public.apple_sign_ins (migration 0123, statement 6). One row per Apple user: the Cognito
 * user it signs in as, and Apple's refresh token, encrypted (token-vault.ts), for the revocation Apple requires
 * when the account is deleted, and (0127) the bundle id it was issued for, which that revocation must name. Before
 * 0127 has run, `ready()` is false and Apple sign-in answers `not_available`.
 */
type Query = (text: string, values?: unknown[]) => Promise<Array<Record<string, unknown>>>

export function createAppleSignInRepository(input: { query: Query }) {
  let ready = false

  return {
    async ready(): Promise<boolean> {
      if (ready) return true
      const result = await input.query(
        `select exists (
           select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'apple_sign_ins' and column_name = 'apple_client_id'
         ) as ready`,
      )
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

    /**
     * Records the sign-in; the newest refresh token, and the app it came from, replace the old ones. One row per Apple
     * user: if the same person signs in from the store app and a staff test build, the latest one is kept.
     */
    async save(row: { subject: string; username: string; clientId: string; refreshTokenCiphertext: string }): Promise<void> {
      await input.query(
        `insert into public.apple_sign_ins (apple_subject, cognito_username, refresh_token_ciphertext, apple_client_id)
         values ($1, $2, $3, $4)
         on conflict (apple_subject) do update
           set cognito_username = excluded.cognito_username,
               refresh_token_ciphertext = excluded.refresh_token_ciphertext,
               apple_client_id = excluded.apple_client_id,
               updated_at = now()`,
        [row.subject, row.username, row.refreshTokenCiphertext, row.clientId],
      )
    },
  }
}

export type AppleSignInRepository = ReturnType<typeof createAppleSignInRepository>
