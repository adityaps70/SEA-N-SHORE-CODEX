import { randomBytes } from 'node:crypto'
import {
  AdminCreateUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
  type UserType,
} from '@aws-sdk/client-cognito-identity-provider'

/**
 * Sign in with Apple: which Cognito user an Apple sign-in becomes. Uses only calls the web task may already make
 * (ListUsers, AdminCreateUser, AdminSetUserPassword: infra/aws/app/auth.tf, ecs_task_cognito_admin).
 *
 * The same linking rule as Google (cognito-pre-sign-up-link.mjs, Architecture message section 5): an Apple email
 * that matches exactly one enabled email-and-password account whose email is verified signs in to that account.
 * Several matches, or a match whose email is not verified, is refused ("sign in with your email and password").
 * No match creates a new account with the email Apple vouches for (often an Apple private relay address).
 */
type CognitoAdminClient = Pick<CognitoIdentityProviderClient, 'send'>

export type AppleAccountLookup =
  | { kind: 'existing'; username: string }
  | { kind: 'none' }
  | { kind: 'conflict' }

export class AppleAccountConflict extends Error {
  constructor() {
    super('apple_account_conflict')
    this.name = 'AppleAccountConflict'
  }
}

function attribute(user: UserType, name: string) {
  return user.Attributes?.find((item) => item.Name === name)?.Value
}

function filterValue(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** A password nobody knows, meeting the pool's policy; the member can set their own with "Forgot password". */
function unusablePassword() {
  return `${randomBytes(32).toString('base64url')}Aa1`
}

export function createAppleAccounts(input: { userPoolId: string; client: CognitoAdminClient }) {
  const { userPoolId, client } = input

  return {
    /** True when the Cognito user still exists and is enabled. */
    async isActive(username: string): Promise<boolean> {
      if (!/^[\w.@+-]{1,128}$/.test(username)) return false
      const response = await client.send(new ListUsersCommand({
        UserPoolId: userPoolId,
        Filter: `username = "${filterValue(username)}"`,
        Limit: 1,
      }))
      const user = response.Users?.[0]
      return Boolean(user && user.Username === username && user.Enabled !== false)
    },

    async findByEmail(email: string): Promise<AppleAccountLookup> {
      const response = await client.send(new ListUsersCommand({
        UserPoolId: userPoolId,
        Filter: `email = "${filterValue(email)}"`,
        Limit: 10,
      }))
      const local = (response.Users ?? []).filter((user) => user.Username && user.UserStatus !== 'EXTERNAL_PROVIDER')
      if (!local.length) return { kind: 'none' }
      const eligible = local.filter((user) => user.Enabled !== false && attribute(user, 'email_verified') === 'true')
      if (eligible.length !== 1 || local.length !== 1) return { kind: 'conflict' }
      return { kind: 'existing', username: eligible[0]!.Username! }
    },

    /** A new, confirmed account for this email; its Cognito username (Cognito makes one, as email is the sign-in name). */
    async create(inputValue: { email: string; name: string | null }): Promise<string> {
      let username: string | undefined
      try {
        const created = await client.send(new AdminCreateUserCommand({
          UserPoolId: userPoolId,
          Username: inputValue.email,
          MessageAction: 'SUPPRESS',
          UserAttributes: [
            { Name: 'email', Value: inputValue.email },
            { Name: 'email_verified', Value: 'true' },
            ...(inputValue.name ? [{ Name: 'name', Value: inputValue.name }] : []),
          ],
        }))
        username = created.User?.Username
      } catch (error) {
        if (error instanceof Error && error.name === 'UsernameExistsException') throw new AppleAccountConflict()
        throw error
      }
      if (!username) throw new Error('apple_account_create_failed')
      // A created user must change its password before signing in; a permanent unknown one makes it CONFIRMED.
      await client.send(new AdminSetUserPasswordCommand({
        UserPoolId: userPoolId,
        Username: username,
        Password: unusablePassword(),
        Permanent: true,
      }))
      return username
    },
  }
}

export type AppleAccounts = ReturnType<typeof createAppleAccounts>
