import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getVerifiedUser: vi.fn(),
  exportCsv: vi.fn(),
}))

vi.mock('@/features/auth/queries', () => ({ getVerifiedUser: mocks.getVerifiedUser }))
vi.mock('@/features/learning/company-training/report-repository', () => ({ trainingReportRepository: { exportCsv: mocks.exportCsv } }))

import { SeatError } from '@/features/learning/company-training/seat-rules'
import { GET } from './route'

const companyId = '55555555-5555-4555-8555-555555555555'
const courseId = '33333333-3333-4333-8333-333333333333'

function get(query = '', headers: Record<string, string> = {}, id = companyId) {
  return GET(new Request(`https://seanshore.example/api/organizations/${id}/training/report/export${query}`, { headers }), { params: Promise.resolve({ companyId: id }) })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.getVerifiedUser.mockResolvedValue({ id: 'user-1', email: 'manager@example.test' })
  mocks.exportCsv.mockResolvedValue('Staff,Rank\r\nPlaceholder Crew,Master\r\n')
})

afterEach(() => {
  vi.useRealTimers()
})

describe('GET /api/organizations/[companyId]/training/report/export', () => {
  it('answers a prefetch with an empty 204 and exports nothing', async () => {
    const response = await get('', { 'next-router-prefetch': '1' })
    expect(response.status).toBe(204)
    expect(mocks.getVerifiedUser).not.toHaveBeenCalled()
    expect(mocks.exportCsv).not.toHaveBeenCalled()
  })

  it('downloads the report as a private CSV attachment with the page filters', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T08:00:00.000Z'))

    const response = await get(`?course=${courseId}&status=not_sharing&vessel=MV+Placeholder+One&rank=Master&extra=1`)

    expect(response.status).toBe(200)
    expect(mocks.exportCsv).toHaveBeenCalledWith({ actorId: 'user-1' }, companyId, { courseId, status: 'not_sharing', vessel: 'MV Placeholder One', rank: 'Master' })
    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="sea-n-shore-training-report-2026-12-29.csv"')
    expect(await response.text()).toBe('Staff,Rank\r\nPlaceholder Crew,Master\r\n')
  })

  it('asks a signed-out visitor to sign in, and answers not found for a bad id or anyone who is not a training manager', async () => {
    mocks.getVerifiedUser.mockResolvedValueOnce(null)
    expect((await get()).status).toBe(401)
    expect((await get('', {}, 'not-a-uuid')).status).toBe(404)
    expect(mocks.exportCsv).not.toHaveBeenCalled()

    mocks.exportCsv.mockRejectedValueOnce(new SeatError('company_training_not_allowed'))
    const refused = await get()
    expect(refused.status).toBe(404)
    expect(await refused.text()).toBe('Not found')
  })

  it('answers 500 without detail when the export fails', async () => {
    mocks.exportCsv.mockRejectedValueOnce(new Error('database down'))
    const response = await get()
    expect(response.status).toBe(500)
    expect(await response.text()).toBe('The report could not be created. Please try again.')
  })
})
