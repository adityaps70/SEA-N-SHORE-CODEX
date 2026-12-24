import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { createMobileRecentSearches } from './recent-searches'

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' } as AwsVerifiedUser

function setup(options: { enabled?: boolean } = {}) {
  const deps = {
    searchEnabled: vi.fn(async () => options.enabled ?? true),
    recent: vi.fn(async () => ['chief officer', 'lng carrier']),
    clear: vi.fn(async () => undefined),
    record: vi.fn(async () => undefined),
  }
  return { deps, recent: createMobileRecentSearches(deps) }
}

const post = (body: unknown, raw?: string) => new Request('https://seanshore.example/api/mobile/v1/search/recent', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: raw ?? JSON.stringify(body),
})

describe('recent searches', () => {
  it('lists the member’s recent searches while the website’s search switch is on for them', async () => {
    const { recent, deps } = setup()
    const response = await recent.list(USER)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ searches: ['chief officer', 'lng carrier'] })
    expect(deps.searchEnabled).toHaveBeenCalledWith(USER.id)
    expect(deps.recent).toHaveBeenCalledWith(USER.id)
  })

  it('shows none while the switch is off, or when the list cannot be read (the website’s best effort)', async () => {
    const off = setup({ enabled: false })
    expect(await (await off.recent.list(USER)).json()).toEqual({ searches: [] })
    expect(off.deps.recent).not.toHaveBeenCalled()
    const failing = setup()
    failing.deps.recent.mockRejectedValue(new Error('db down'))
    const response = await failing.recent.list(USER)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ searches: [] })
  })

  it('clears the member’s list', async () => {
    const { recent, deps } = setup()
    expect(await (await recent.clear(USER)).json()).toEqual({ cleared: true })
    expect(deps.clear).toHaveBeenCalledWith(USER.id)
  })

  it('records a committed search for the member, with the kind of result opened', async () => {
    const { recent, deps } = setup()
    expect(await (await recent.record(USER, post({ query: 'Chief Officer', resultCount: 12, clickedKind: 'job' }))).json()).toEqual({ recorded: true })
    expect(deps.record).toHaveBeenCalledWith(USER.id, 'Chief Officer', { resultCount: 12, clickedKind: 'job' })
    await recent.record(USER, post({ query: 'bosun', resultCount: 0 }))
    expect(deps.record).toHaveBeenLastCalledWith(USER.id, 'bosun', { resultCount: 0, clickedKind: null })
  })

  it('refuses what the website would ignore (400, never 401) without recording', async () => {
    const { recent, deps } = setup()
    for (const body of [
      { query: '   ', resultCount: 1 },
      { query: 'a'.repeat(81), resultCount: 1 },
      { query: 'master', resultCount: -1 },
      { query: 'master', resultCount: 1.5 },
      { query: 'master', resultCount: 1, clickedKind: 'hashtag' },
      { query: 'master', resultCount: 1, extra: true },
    ]) expect((await recent.record(USER, post(body))).status).toBe(400)
    expect((await recent.record(USER, post(null, '{'))).status).toBe(400)
    expect(deps.record).not.toHaveBeenCalled()
  })

  it('answers recorded false when the log line is lost', async () => {
    const { recent, deps } = setup()
    deps.record.mockRejectedValue(new Error('db down'))
    const response = await recent.record(USER, post({ query: 'master', resultCount: 1 }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ recorded: false })
  })
})
