import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const send = vi.hoisted(() => vi.fn<(input: unknown) => Promise<{ ok: boolean; error?: string }>>())
vi.mock('../member-actions', () => ({ sendInterestAction: send }))

import { OPPORTUNITY_NOTICE, OPPORTUNITY_NOTICE_VERSION } from '../wording'
import { InterestButton } from './interest-button'

afterEach(() => cleanup())

describe('“I’m interested” form', () => {
  it('shows the notice, sends only once it is accepted, and keeps the note after a refusal', async () => {
    send.mockResolvedValueOnce({ ok: false, error: 'Placeholder refusal' }).mockResolvedValueOnce({ ok: true })
    render(<InterestButton opportunityId="placeholder-id" />)
    fireEvent.click(screen.getByRole('button', { name: 'I’m interested' }))
    expect(screen.getByText(OPPORTUNITY_NOTICE)).toBeInTheDocument()
    const submit = screen.getByRole('button', { name: 'Send request' })
    expect(submit).toBeDisabled()
    const note = screen.getByLabelText(/Note to the business/)
    fireEvent.change(note, { target: { value: 'Placeholder note' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'I have read this notice.' }))
    fireEvent.click(submit)
    expect(await screen.findByRole('alert')).toHaveTextContent('Placeholder refusal')
    expect(note).toHaveValue('Placeholder note')
    expect(send).toHaveBeenCalledWith({ opportunityId: 'placeholder-id', note: 'Placeholder note', noticeAccepted: true, noticeVersion: OPPORTUNITY_NOTICE_VERSION })
    // The message can appear a moment before the button is active again.
    await waitFor(() => expect(submit).toBeEnabled())
    fireEvent.click(submit)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })
})
