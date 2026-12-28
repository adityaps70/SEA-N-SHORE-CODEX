import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const action = vi.fn()
vi.mock('../founding-badge-actions', () => ({ setFoundingBadgeHiddenAction: (hidden: boolean) => action(hidden) }))

const { FoundingBadgeVisibility } = await import('./founding-badge-visibility')

afterEach(() => {
  cleanup()
  action.mockReset()
})

describe('FoundingBadgeVisibility', () => {
  it('hides the badge, then shows it again', async () => {
    action.mockImplementation(async (hidden: boolean) => ({ ok: true, hidden }))
    render(<FoundingBadgeVisibility initialHidden={false} />)
    const box = screen.getByRole('checkbox', { name: 'Show my Founding Member badge' })
    expect(box).toBeChecked()
    fireEvent.click(box)
    await waitFor(() => expect(screen.getByText(/Hidden\. Other members/)).toBeInTheDocument())
    expect(action).toHaveBeenLastCalledWith(true)
    expect(box).not.toBeChecked()
    fireEvent.click(box)
    await waitFor(() => expect(box).toBeChecked())
    expect(action).toHaveBeenLastCalledWith(false)
  })

  it('keeps the choice and shows the error when saving fails', async () => {
    action.mockResolvedValue({ ok: false, error: 'Your choice could not be saved. Try again.' })
    render(<FoundingBadgeVisibility initialHidden />)
    const box = screen.getByRole('checkbox', { name: 'Show my Founding Member badge' })
    fireEvent.click(box)
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be saved')
    expect(box).not.toBeChecked()
  })
})
