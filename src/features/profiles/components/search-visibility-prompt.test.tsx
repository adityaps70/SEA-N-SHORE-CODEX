import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ setPrivacyPreference: vi.fn() }))
vi.mock('../privacy-actions', () => ({ setPrivacyPreference: mocks.setPrivacyPreference }))

import { SEARCH_PROMPT_DISMISSED_KEY, SearchVisibilityPrompt } from './search-visibility-prompt'

describe('SearchVisibilityPrompt (SEO round 1, 7)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    mocks.setPrivacyPreference.mockResolvedValue({ ok: true, value: true })
  })
  afterEach(() => cleanup())

  it('turns search engine listing on only when the member chooses it', async () => {
    render(<SearchVisibilityPrompt />)
    expect(mocks.setPrivacyPreference).not.toHaveBeenCalled()
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Show my profile on search engines' })))
    expect(mocks.setPrivacyPreference).toHaveBeenCalledWith('allowSearchIndexing', true)
    expect(screen.getByRole('heading', { name: 'Your profile can now appear in Google' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Settings › Privacy' })).toHaveAttribute('href', '/settings/privacy')
  })

  it('hides for good on this device after "Not now"', () => {
    const { unmount } = render(<SearchVisibilityPrompt />)
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(screen.queryByRole('button', { name: 'Not now' })).not.toBeInTheDocument()
    expect(window.localStorage.getItem(SEARCH_PROMPT_DISMISSED_KEY)).toBe('1')
    unmount()
    render(<SearchVisibilityPrompt />)
    expect(screen.queryByRole('button', { name: 'Show my profile on search engines' })).not.toBeInTheDocument()
    expect(mocks.setPrivacyPreference).not.toHaveBeenCalled()
  })

  it('shows the error and keeps the choice open when saving fails', async () => {
    mocks.setPrivacyPreference.mockResolvedValue({ ok: false, error: 'We could not save this setting. Please try again.' })
    render(<SearchVisibilityPrompt />)
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Show my profile on search engines' })))
    expect(screen.getByRole('alert')).toHaveTextContent('We could not save this setting.')
    expect(screen.getByRole('button', { name: 'Show my profile on search engines' })).toBeEnabled()
  })
})
