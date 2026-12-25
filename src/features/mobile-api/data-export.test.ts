import { describe, expect, it, vi } from 'vitest'
import { accountExportDownload } from '@/features/account-export/download'
import { createMobileDataExport } from './data-export'

const viewer = { id: '0a1b2c3d-0000-4000-8000-000000000001', cognitoSub: 'sub-1', email: 'member@example.com' }
const get = (query = '') => new Request(`https://seanshore.example/api/mobile/v1/account/export${query}`)

describe('mobile Download my data', () => {
  it('builds the website’s export for the member, JSON by default', async () => {
    const exportAccountData = vi.fn(async () => ({ profile: { headline: 'Placeholder' } }))
    const download = vi.fn((member: { profileId: string; email: string | null }, format: 'json' | 'zip') => accountExportDownload(member, format, exportAccountData))
    const response = await createMobileDataExport({ download }).download(viewer, get())
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="sea-n-shore-data-export-\d{4}-\d{2}-\d{2}\.json"$/)
    const body = await response.json()
    expect(body).toMatchObject({ schemaVersion: 1, account: { profileId: viewer.id, email: viewer.email }, data: { profile: { headline: 'Placeholder' } } })
    expect(exportAccountData).toHaveBeenCalledWith(viewer.id)
  })

  it('gives a ZIP when asked', async () => {
    const download = vi.fn((member: { profileId: string; email: string | null }, format: 'json' | 'zip') => accountExportDownload(member, format, async () => ({})))
    const response = await createMobileDataExport({ download }).download(viewer, get('?format=zip'))
    expect(response.headers.get('content-type')).toBe('application/zip')
    expect(download).toHaveBeenCalledWith({ profileId: viewer.id, email: viewer.email }, 'zip')
  })

  it('refuses another format and says sorry, in the website’s words, when the export fails', async () => {
    const download = vi.fn(async () => { throw new Error('db') })
    const exporter = createMobileDataExport({ download })
    const wrong = await exporter.download(viewer, get('?format=csv'))
    expect(wrong.status).toBe(400)
    expect((await wrong.json()).error.message).toBe('Choose either ZIP or JSON for your data export.')
    expect(download).not.toHaveBeenCalled()
    const failed = await exporter.download(viewer, get())
    expect(failed.status).toBe(500)
    expect((await failed.json()).error.message).toBe('We could not prepare your data export right now. Please try again.')
  })
})
