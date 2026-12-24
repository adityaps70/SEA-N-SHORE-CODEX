import { AsyncLocalStorage } from 'node:async_hooks'
import type { TestDatabase } from '@/lib/db/test-database'

/**
 * Test-only stand-ins that let the real pages and actions run against the in-process Postgres as a chosen member.
 * Used inside vi.mock factories, so this file imports no application code.
 */
const state: { db: TestDatabase | null; viewer: string | null; statements: string[] } = { db: null, viewer: null, statements: [] }
const inTransaction = new AsyncLocalStorage<true>()

export const testApp = {
  use(db: TestDatabase) { state.db = db },
  /** Null is a signed-out visitor. */
  signIn(profileId: string | null) { state.viewer = profileId },
  /** The SQL run by `work`, to prove what was never even read. */
  async statementsOf(work: () => Promise<unknown>) {
    state.statements = []
    await work().catch(() => undefined)
    return [...state.statements]
  },
}

const database = () => {
  if (!state.db) throw new Error('test database not set')
  return state.db
}

export const databaseModule = {
  query: async (text: string, values?: readonly unknown[]) => {
    state.statements.push(text)
    // PGlite has one connection: a read outside an open transaction would wait for it for ever.
    if (inTransaction.getStore()) throw new Error('query outside the open transaction')
    return database().query(text, values)
  },
  withTransaction: async <T>(work: (client: unknown) => Promise<T>) => database().transaction((tx) => inTransaction.run(true, () => work({
    query: async (text: string, values?: readonly unknown[]) => {
      state.statements.push(text)
      return { rows: await tx(text, values) }
    },
  }))),
}

class SignInNeeded extends Error {
  constructor() {
    super('Authentication required.')
    this.name = 'AwsAuthenticationRequiredError'
  }
}

/** Like the real sign-in check: a suspended or closing account counts as signed out. */
async function currentUser() {
  if (!state.viewer) return null
  const [row] = await database().query(`select account_status::text as status from public.profiles where id = $1`, [state.viewer])
  if (!row || row.status === 'suspended' || row.status === 'deletion_requested') return null
  return { id: state.viewer, cognitoSub: `sub-${state.viewer}`, email: null }
}

export const authModule = {
  requireAwsUser: async () => {
    const user = await currentUser()
    if (!user) throw new SignInNeeded()
    return user
  },
  getVerifiedAwsUser: currentUser,
  getVerifiedUser: currentUser,
  requireUser: async () => authModule.requireAwsUser(),
}

/** The authenticator app is answered in these tests; the role is still read from the database. */
export const mfaModule = {
  enforcePlatformAdminMfa: async () => undefined,
  adminActionMfaMissing: async () => false,
  canUsePlatformAdminAuthority: async (userId: string) => (await database().query(
    `select 1 from public.user_roles where user_id = $1 and role::text = 'administrator'`, [userId],
  )).length > 0,
}

export const navigationModule = {
  notFound: () => { throw new Error('NOT_FOUND') },
  redirect: (href: string) => { throw new Error(`REDIRECT ${href}`) },
  usePathname: () => '/opportunities',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push() {}, replace() {}, refresh() {}, prefetch() {}, back() {}, forward() {} }),
}
