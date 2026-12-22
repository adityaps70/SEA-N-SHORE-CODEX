import { describe, expect, it, vi } from 'vitest'
import type { AwsVerifiedUser } from '@/features/auth/aws-queries'
import { createMobilePush, type MobilePushDependencies } from './push'

const viewer: AwsVerifiedUser = { id: '00000000-0000-4000-8000-000000000001', cognitoSub: 'sub', email: 'viewer@example.org' }
const TOKEN = 'ExponentPushToken[abcdefghijklmnopqrstuv]'

function setup(overrides: Partial<MobilePushDependencies> = {}) {
  const deps: MobilePushDependencies = {
    enabled: () => true,
    sessionIdFor: vi.fn(async () => 'session-1'),
    registerDevice: vi.fn(async () => undefined),
    removeDevice: vi.fn(async () => undefined),
    getPreferences: vi.fn(async () => ({ messages: true, connection_requests: true, comments: false, mentions: true })),
    setPreference: vi.fn(async () => true),
    ...overrides,
  }
  return { push: createMobilePush(deps), deps }
}

const post = (body: unknown) => new Request('https://example.test/api/mobile/v1/push/devices', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

describe('mobile push routes', () => {
  it('are not available until the server switch is on', async () => {
    const { push, deps } = setup({ enabled: () => false })
    expect((await push.register(viewer, post({ token: TOKEN, platform: 'android' }))).status).toBe(404)
    expect((await push.preferences(viewer)).status).toBe(404)
    expect(deps.registerDevice).not.toHaveBeenCalled()
  })

  it('registers this phone under the current sign-in, and removes it', async () => {
    const { push, deps } = setup()
    expect(await (await push.register(viewer, post({ token: TOKEN, platform: 'ios', appVersion: '1.0.0' }))).json()).toEqual({ registered: true })
    expect(deps.registerDevice).toHaveBeenCalledWith({ profileId: viewer.id, sessionId: 'session-1', token: TOKEN, platform: 'ios', appVersion: '1.0.0' })
    expect((await push.register(viewer, post({ token: 'not-a-token', platform: 'ios' }))).status).toBe(400)
    expect((await push.register(viewer, post({ token: TOKEN, platform: 'web' }))).status).toBe(400)
    expect(await (await push.remove(viewer, post({ token: TOKEN }))).json()).toEqual({ removed: true })
    expect(deps.removeDevice).toHaveBeenCalledWith(viewer.id, TOKEN)
  })

  it('reads and changes the four switches', async () => {
    const { push, deps } = setup()
    const body = await (await push.preferences(viewer)).json()
    expect(body.available).toBe(true)
    expect(body.preferences.map((item: { kind: string; enabled: boolean }) => [item.kind, item.enabled])).toEqual([
      ['messages', true], ['connection_requests', true], ['comments', false], ['mentions', true],
    ])
    expect(body.preferences[0].description).toBe('Who sent you a message. The message itself is never shown.')
    await push.setPreference(viewer, post({ kind: 'comments', enabled: true }))
    expect(deps.setPreference).toHaveBeenCalledWith(viewer.id, 'comments', true)
    expect((await push.setPreference(viewer, post({ kind: 'jobs', enabled: true }))).status).toBe(400)
  })
})
