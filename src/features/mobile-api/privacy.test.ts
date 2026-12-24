import { describe, expect, it, vi } from 'vitest'
import { createMobilePrivacy, MOBILE_PRIVACY_OPTIONS, type MobilePrivacyDependencies } from './privacy'

const USER = { id: '11111111-1111-4111-8111-111111111111', cognitoSub: 'sub-1', email: 'member@example.com' }

function build(overrides: Partial<MobilePrivacyDependencies> = {}) {
  const deps: MobilePrivacyDependencies = {
    preferences: vi.fn(async () => ({ showInPeopleSuggestions: false, openToRecruiters: true, allowSearchIndexing: false })),
    choices: vi.fn(async () => ({ messagePermission: 'everyone' as const, connectionsVisibility: 'only_me' as const })),
    persona: vi.fn(async () => 'seafarer'),
    savePreference: vi.fn(async (_id: string, _key: string, value: boolean) => ({ ok: true as const, value })),
    saveChoice: vi.fn(async () => ({ ok: true as const })),
    ...overrides,
  }
  return { deps, privacy: createMobilePrivacy(deps) }
}

const post = (body: unknown) => new Request('https://seanshore.example/api/mobile/v1/settings/privacy', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe('mobile privacy settings', () => {
  it('returns the member’s switches, choices, whether open to work is offered, and the choice labels', async () => {
    const { deps, privacy } = build()
    const response = await privacy.get(USER)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.json()).toEqual({
      preferences: { showInPeopleSuggestions: false, openToRecruiters: true, allowSearchIndexing: false },
      choices: { messagePermission: 'everyone', connectionsVisibility: 'only_me' },
      offerOpenToWork: true,
      options: MOBILE_PRIVACY_OPTIONS,
    })
    expect(deps.preferences).toHaveBeenCalledWith(USER.id)
    expect(deps.persona).toHaveBeenCalledWith(USER)
    expect(MOBILE_PRIVACY_OPTIONS.messagePermissions.map((option) => option.value)).toEqual(['everyone', 'connections', 'nobody'])
  })

  it('falls back to the defaults when a read fails, as the website page does, and offers open to work by persona', async () => {
    const { privacy } = build({
      preferences: vi.fn(async () => { throw new Error('down') }),
      choices: vi.fn(async () => { throw new Error('down') }),
      persona: vi.fn(async () => 'seafarer_family'),
    })
    const body = await (await privacy.get(USER)).json()
    expect(body.preferences).toEqual({ showInPeopleSuggestions: true, openToRecruiters: false, allowSearchIndexing: false })
    expect(body.choices).toEqual({ messagePermission: 'connections', connectionsVisibility: 'connections' })
    expect(body.offerOpenToWork).toBe(false)
  })

  it('saves a switch or a choice for the bearer member', async () => {
    const { deps, privacy } = build()
    const one = await privacy.change(USER, post({ key: 'allowSearchIndexing', value: true }))
    expect(one.status).toBe(200)
    expect(await one.json()).toEqual({ key: 'allowSearchIndexing', value: true })
    expect(deps.savePreference).toHaveBeenCalledWith(USER.id, 'allowSearchIndexing', true)
    const two = await privacy.change(USER, post({ key: 'messagePermission', value: 'nobody' }))
    expect(await two.json()).toEqual({ key: 'messagePermission', value: 'nobody' })
    expect(deps.saveChoice).toHaveBeenCalledWith(USER.id, 'messagePermission', 'nobody')
  })

  it('refuses unknown keys, wrong value types and extra fields (400) without saving', async () => {
    const { deps, privacy } = build()
    for (const body of [
      { key: 'showInPeopleSuggestions', value: 'yes' },
      { key: 'messagePermission', value: true },
      { key: 'messagePermission', value: 'nobody', profileId: 'other' },
      { value: true },
    ]) {
      const response = await privacy.change(USER, post(body))
      expect(response.status, JSON.stringify(body)).toBe(400)
      expect((await response.json()).error.code).toBe('invalid_request')
    }
    expect(deps.savePreference).not.toHaveBeenCalled()
    expect(deps.saveChoice).not.toHaveBeenCalled()
  })

  it('maps the website refusals: open to work for other personas is 403, an unknown choice 400, a failed save 500, never 401', async () => {
    const refused = build({ savePreference: vi.fn(async () => ({ ok: false as const, error: 'This setting is for seafarers and shore professionals.' })) })
    const one = await refused.privacy.change(USER, post({ key: 'openToRecruiters', value: true }))
    expect(one.status).toBe(403)
    expect((await one.json()).error).toEqual({ code: 'not_permitted', message: 'This setting is for seafarers and shore professionals.' })
    const unknown = build({ saveChoice: vi.fn(async () => ({ ok: false as const, error: 'Unknown setting.' })) })
    expect((await unknown.privacy.change(USER, post({ key: 'connectionsVisibility', value: 'friends' }))).status).toBe(400)
    const failed = build({ saveChoice: vi.fn(async () => ({ ok: false as const, error: 'We could not save this setting. Please try again.' })) })
    const three = await failed.privacy.change(USER, post({ key: 'connectionsVisibility', value: 'everyone' }))
    expect(three.status).toBe(500)
    expect((await three.json()).error.code).toBe('server_error')
  })
})
