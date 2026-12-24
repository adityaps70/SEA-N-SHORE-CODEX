import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../test-account-actions', () => ({ setTestAccountAction: vi.fn(async (state: unknown) => state) }))

const { TestAccountPanel } = await import('./test-account-panel')

afterEach(() => cleanup())

const profileId = '11111111-1111-4111-8111-111111111111'

/** Test / tutorial accounts (migration 0125): Admin › Users › a member › Test / tutorial account. */
describe('TestAccountPanel', () => {
  it('offers to mark an ordinary account, with a required reason', () => {
    const { container } = render(<TestAccountPanel profileId={profileId} testAccount={false} />)
    expect(screen.getByRole('heading', { name: 'Test / tutorial account' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: /Reason/ })).toBeRequired()
    expect(container.querySelector('input[name="profileId"]')).toHaveAttribute('value', profileId)
    expect(container.querySelector('input[name="testAccount"]')).toHaveAttribute('value', 'on')
    expect(screen.getByRole('button', { name: 'Mark as test / tutorial account' })).toBeInTheDocument()
    expect(screen.getByText(/still signs in and uses everything/)).toBeInTheDocument()
  })

  it('offers to turn it off for a marked account', () => {
    const { container } = render(<TestAccountPanel profileId={profileId} testAccount />)
    expect(container.querySelector('input[name="testAccount"]')).toHaveAttribute('value', 'off')
    expect(screen.getByRole('button', { name: 'Turn off test / tutorial account' })).toBeInTheDocument()
    expect(screen.getByText(/is marked as a test \/ tutorial account/)).toBeInTheDocument()
  })
})
