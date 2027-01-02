import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  savePrivateTraining: vi.fn(),
  switchOffPrivateTraining: vi.fn(),
  setIncludedPlatformCourses: vi.fn(),
  setPlatformCoursesOrganization: vi.fn(),
}))

vi.mock('../private-training-admin-actions', () => ({
  savePrivateTraining: mocks.savePrivateTraining,
  switchOffPrivateTraining: mocks.switchOffPrivateTraining,
  setIncludedPlatformCourses: mocks.setIncludedPlatformCourses,
  setPlatformCoursesOrganization: mocks.setPlatformCoursesOrganization,
}))

import { AdminPrivateTrainingPanel, type AdminPrivateTrainingSettings } from './admin-private-training-panel'

/** Admin › Organizations › Private training: our own courses (owner, 30 Dec 2026). Placeholders only. */
const companyId = '44444444-4444-4444-8444-444444444444'
const noUsage = { staffUsed: 0, activeCourses: 0, videoSeconds: 0, viewingSeconds: { thisMonth: 0, total: 0 } }
const onSettings: AdminPrivateTrainingSettings = {
  enabled: true, open: true, endsAt: '2099-06-30T18:30:00.000Z', staffLimit: 100, videoHoursLimit: 20, activeCourseLimit: 40, dailyInviteLimit: 300,
}

afterEach(() => cleanup())
beforeEach(() => {
  vi.clearAllMocks()
  mocks.setIncludedPlatformCourses.mockResolvedValue({ ok: true, message: 'Done.' })
  mocks.setPlatformCoursesOrganization.mockResolvedValue({ ok: true, message: 'Saved. This organization’s public courses are the ones included.' })
})

function panel(included: { platformCourses: 'this' | 'other' | 'none'; includesPlatformCourses: boolean | null }) {
  return render(<AdminPrivateTrainingPanel companyId={companyId} verified closed={false} settings={onSettings} usage={noUsage} included={included} />)
}

describe('the organization’s “Sea N Shore’s courses” switch', () => {
  it('is off by default and switches on in one step', async () => {
    panel({ platformCourses: 'other', includesPlatformCourses: false })
    expect(screen.getByText('Not included')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Include Sea N Shore’s courses' }))
    await waitFor(() => expect(mocks.setIncludedPlatformCourses).toHaveBeenCalledWith(companyId, true))
  })

  it('asks before switching off, and warns when our own organization is not set', async () => {
    panel({ platformCourses: 'none', includesPlatformCourses: true })
    expect(screen.getByText('Nothing is included until Sea N Shore’s own organization is set.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Stop including Sea N Shore’s courses' }))
    expect(mocks.setIncludedPlatformCourses).not.toHaveBeenCalled()
    expect(screen.getByRole('group', { name: 'Confirm no longer including Sea N Shore’s courses' }).textContent).toContain(
      'Stop including Sea N Shore’s courses? Staff can no longer open the paid ones they were given. Free courses stay open, and progress and certificates are kept.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Yes, stop including them' }))
    await waitFor(() => expect(mocks.setIncludedPlatformCourses).toHaveBeenCalledWith(companyId, false))
  })

  it('is not shown for an organization that never had private training', () => {
    render(<AdminPrivateTrainingPanel companyId={companyId} verified closed={false} settings={null} usage={noUsage} included={{ platformCourses: 'none', includesPlatformCourses: null }} />)
    expect(screen.queryByRole('button', { name: 'Include Sea N Shore’s courses' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Make this Sea N Shore’s own organization' })).toBeTruthy()
  })
})

describe('Sea N Shore’s own organization (rule 6)', () => {
  it('asks before making this organization our own, then saves', async () => {
    panel({ platformCourses: 'other', includesPlatformCourses: false })
    expect(screen.getByText('Another organization')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Make this Sea N Shore’s own organization' }))
    expect(mocks.setPlatformCoursesOrganization).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Yes, make it Sea N Shore’s own' }))
    await waitFor(() => expect(mocks.setPlatformCoursesOrganization).toHaveBeenCalledWith(companyId, 'set'))
    expect(screen.getByRole('status').textContent).toBe('Saved. This organization’s public courses are the ones included.')
  })

  it('offers Clear only on our own organization, with a confirm step', async () => {
    panel({ platformCourses: 'this', includesPlatformCourses: null })
    expect(screen.getByText('This organization')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, clear it' }))
    await waitFor(() => expect(mocks.setPlatformCoursesOrganization).toHaveBeenCalledWith(companyId, 'clear'))
  })
})
