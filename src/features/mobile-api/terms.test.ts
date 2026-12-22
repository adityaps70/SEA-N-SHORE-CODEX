import { describe, expect, it, vi } from 'vitest'
import { TERMS_VERSION } from '@/features/legal/terms'
import { createMobileTerms, TERMS_CHECKBOX_LABEL, type MobileTermsRepository } from './terms'

const PROFILE = '11111111-1111-4111-8111-111111111111'

function setup(accepted: boolean | null, recorded = true) {
  const repository: MobileTermsRepository = {
    hasAccepted: vi.fn(async () => accepted),
    record: vi.fn(async () => recorded),
  }
  return { repository, terms: createMobileTerms({ repository, siteOrigin: () => 'https://seanshore.net' }) }
}

function accept(body: unknown) {
  return new Request('https://seanshore.net/api/mobile/v1/terms', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('GET /api/mobile/v1/terms', () => {
  it('requires the step for a member who has not accepted the current version', async () => {
    const { terms, repository } = setup(false)
    const response = await terms.status(PROFILE)

    expect(await response.json()).toEqual({
      currentVersion: TERMS_VERSION,
      accepted: false,
      required: true,
      checkboxLabel: TERMS_CHECKBOX_LABEL,
      links: { terms: 'https://seanshore.net/app-view/terms', privacy: 'https://seanshore.net/app-view/privacy' },
    })
    expect(repository.hasAccepted).toHaveBeenCalledWith(PROFILE, TERMS_VERSION)
    expect(TERMS_CHECKBOX_LABEL).toBe('I am 18 or older and I agree to the Terms of Use and Privacy Policy.')
  })

  it('does not require it once accepted, nor before migration 0123 (nothing could be recorded)', async () => {
    expect(await (await setup(true).terms.status(PROFILE)).json()).toMatchObject({ accepted: true, required: false })
    expect(await (await setup(null).terms.status(PROFILE)).json()).toMatchObject({ accepted: null, required: false })
  })
})

describe('POST /api/mobile/v1/terms', () => {
  it('records the current version from the app', async () => {
    const { terms, repository } = setup(false)
    const response = await terms.accept(PROFILE, accept({ version: TERMS_VERSION, accepted: true }))

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ accepted: true, version: TERMS_VERSION })
    expect(repository.record).toHaveBeenCalledWith(PROFILE, 'app', TERMS_VERSION)
  })

  it('refuses an untick and an older version, recording nothing', async () => {
    const { terms, repository } = setup(false)
    expect((await terms.accept(PROFILE, accept({ version: TERMS_VERSION, accepted: false }))).status).toBe(400)
    const changed = await terms.accept(PROFILE, accept({ version: '2026-01-01', accepted: true }))
    expect(changed.status).toBe(409)
    expect(((await changed.json()) as { error: { code: string } }).error.code).toBe('terms_changed')
    expect(repository.record).not.toHaveBeenCalled()
  })

  it('still lets the member go on before migration 0123, with a warning in the log', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { terms } = setup(null, false)
    expect((await terms.accept(PROFILE, accept({ version: TERMS_VERSION, accepted: true }))).status).toBe(200)
    expect(warn).toHaveBeenCalledWith('[terms_acceptance_not_recorded]', { source: 'app', reason: 'table_missing' })
    warn.mockRestore()
  })
})
