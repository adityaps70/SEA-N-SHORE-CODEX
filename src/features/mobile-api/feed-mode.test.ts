import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { createMobileFeedMode } from './feed-mode'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }

function post(body: unknown, contentType = 'application/json') {
  return new Request('https://seanshore.example/api/mobile/v1/feed/mode', {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function setup() {
  const saveMode = vi.fn(async () => undefined)
  return { saveMode, feedMode: createMobileFeedMode({ saveMode }) }
}

describe('POST /api/mobile/v1/feed/mode', () => {
  it.each(['top', 'recent'] as const)('saves %s for the bearer member with the website’s store', async (mode) => {
    const { feedMode, saveMode } = setup()
    const response = await feedMode.setMode(viewer, post({ mode }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ mode })
    expect(saveMode).toHaveBeenCalledWith(viewer.id, mode)
  })

  it('refuses anything else as 400 (never 401), saving nothing', async () => {
    const { feedMode, saveMode } = setup()
    for (const body of [{ mode: 'v1' }, { mode: 'TOP' }, { mode: null }, {}, { mode: 'top', extra: 1 }, ['top'], 'top']) {
      const response = await feedMode.setMode(viewer, post(body))
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: { code: 'invalid_request' } })
    }
    expect((await feedMode.setMode(viewer, post('{not json'))).status).toBe(400)
    expect((await feedMode.setMode(viewer, post({ mode: 'top' }, 'text/plain'))).status).toBe(415)
    expect(saveMode).not.toHaveBeenCalled()
  })

  it('lets a store failure through to the route’s 500, as the website reports it could not change the feed', async () => {
    const { feedMode, saveMode } = setup()
    saveMode.mockRejectedValueOnce(new Error('db down'))
    await expect(feedMode.setMode(viewer, post({ mode: 'recent' }))).rejects.toThrow('db down')
  })
})
