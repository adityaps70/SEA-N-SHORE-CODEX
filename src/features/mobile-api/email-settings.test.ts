import { describe, expect, it, vi } from 'vitest'
import { createMobileEmailSettings, type MobileEmailSettingsDependencies } from './email-settings'

const viewer = { id: '0a1b2c3d-0000-4000-8000-000000000001', cognitoSub: 'sub-1', email: 'member@example.com' }
const ZONES = new Set(['Asia/Kolkata', 'Europe/London'])

function setup(overrides: Partial<MobileEmailSettingsDependencies> = {}) {
  const deps: MobileEmailSettingsDependencies = {
    activity: vi.fn(async () => ({ messages: true, connection_requests: false, comments: true, mentions: true })),
    setActivity: vi.fn(async () => true),
    topics: vi.fn(async () => ({ job_alerts: true, weekly_digest: false })),
    setTopic: vi.fn(async () => undefined),
    learning: vi.fn(async () => true),
    setLearning: vi.fn(async () => undefined),
    timeZone: vi.fn(async () => ({ source: 'manual' as const, timeZone: 'Asia/Kolkata' })),
    saveTimeZone: vi.fn(async () => undefined),
    isValidTimeZone: (value: unknown): value is string => typeof value === 'string' && ZONES.has(value),
    ...overrides,
  }
  return { settings: createMobileEmailSettings(deps), deps }
}
const post = (body: unknown) => new Request('https://seanshore.example/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('mobile Settings › Email notifications', () => {
  it('shows every switch and the time zone for session emails', async () => {
    const { settings, deps } = setup()
    expect(await (await settings.get(viewer)).json()).toEqual({
      activity: { messages: true, connection_requests: false, comments: true, mentions: true },
      jobAlerts: true, weeklyDigest: false, learning: true, timeZone: { source: 'manual', timeZone: 'Asia/Kolkata' },
    })
    for (const read of [deps.activity, deps.topics, deps.learning, deps.timeZone]) expect(read).toHaveBeenCalledWith(viewer.id)
  })

  it('shows the defaults (on) when the newer switches are not there yet, as the website does', async () => {
    const { settings } = setup({ activity: vi.fn(async () => { throw new Error('no column') }), topics: vi.fn(async () => { throw new Error('no table') }) })
    const body = await (await settings.get(viewer)).json()
    expect(body.activity).toEqual({ messages: true, connection_requests: true, comments: true, mentions: true })
    expect([body.jobAlerts, body.weeklyDigest]).toEqual([true, true])
  })

  it('turns each kind of email on or off for the member', async () => {
    const { settings, deps } = setup()
    expect((await settings.update(viewer, post({ setting: 'comments', enabled: false }))).status).toBe(200)
    expect(deps.setActivity).toHaveBeenCalledWith(viewer.id, 'comments', false)
    await settings.update(viewer, post({ setting: 'weekly_digest', enabled: true }))
    expect(deps.setTopic).toHaveBeenCalledWith(viewer.id, 'weekly_digest', true)
    await settings.update(viewer, post({ setting: 'learning', enabled: false }))
    expect(deps.setLearning).toHaveBeenCalledWith(viewer.id, false)
  })

  it('saves the time zone: automatic, or one from the list', async () => {
    const { settings, deps } = setup()
    expect((await settings.update(viewer, post({ setting: 'time_zone', source: 'manual', timeZone: 'Europe/London' }))).status).toBe(200)
    expect(deps.saveTimeZone).toHaveBeenCalledWith(viewer.id, { source: 'manual', timeZone: 'Europe/London' })
    await settings.update(viewer, post({ setting: 'time_zone', source: 'auto', timeZone: null }))
    expect(deps.saveTimeZone).toHaveBeenLastCalledWith(viewer.id, { source: 'auto', timeZone: null })
    const wrong = await settings.update(viewer, post({ setting: 'time_zone', source: 'manual', timeZone: 'Mars/Base' }))
    expect(wrong.status).toBe(400)
    expect((await wrong.json()).error.message).toBe('Choose a time zone from the list.')
  })

  it('refuses anything else and says sorry, in the website’s words, when a save fails', async () => {
    const { settings } = setup()
    expect((await settings.update(viewer, post({ setting: 'newsletter', enabled: true }))).status).toBe(400)
    expect((await settings.update(viewer, post({ setting: 'comments', enabled: 'yes' }))).status).toBe(400)
    const unsaved = await setup({ setActivity: vi.fn(async () => false) }).settings.update(viewer, post({ setting: 'messages', enabled: false }))
    expect((await unsaved.json()).error.message).toBe('Your email setting could not be saved. Please try again.')
    const broken = await setup({ setTopic: vi.fn(async () => { throw new Error('db') }) }).settings.update(viewer, post({ setting: 'job_alerts', enabled: false }))
    expect(broken.status).toBe(500)
  })
})
