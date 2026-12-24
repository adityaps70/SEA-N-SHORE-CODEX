import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ replace: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: mocks.replace, push: vi.fn(), refresh: vi.fn() }) }))

import { NETWORK_SEARCH_DEBOUNCE_MS, NetworkLiveSearch } from './network-live-search'

beforeEach(() => {
  vi.useFakeTimers()
  mocks.replace.mockReset()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function renderHero(initialQuery = '') {
  return render(<NetworkLiveSearch variant="hero" id="network-search" tab="discover" initialQuery={initialQuery} label="Search Sea N Shore members" placeholder="Search" />)
}

describe('My Network people search (search as you type)', () => {
  it('searches 300 ms after the last keystroke, once, with the latest text', () => {
    renderHero()
    const field = screen.getByRole('searchbox', { name: 'Search Sea N Shore members' })
    expect(NETWORK_SEARCH_DEBOUNCE_MS).toBe(300)

    fireEvent.change(field, { target: { value: 'chi' } })
    act(() => { vi.advanceTimersByTime(200) })
    fireEvent.change(field, { target: { value: 'chief ' } })
    act(() => { vi.advanceTimersByTime(299) })
    expect(mocks.replace).not.toHaveBeenCalled()

    act(() => { vi.advanceTimersByTime(1) })
    expect(mocks.replace).toHaveBeenCalledTimes(1)
    expect(mocks.replace).toHaveBeenCalledWith('/network?tab=discover&q=chief', { scroll: false })
    expect(field).toHaveValue('chief ')
  })

  it('still searches at once on Enter, without a second search later', () => {
    renderHero()
    const field = screen.getByRole('searchbox', { name: 'Search Sea N Shore members' })
    fireEvent.change(field, { target: { value: 'Master' } })
    fireEvent.submit(field.closest('form')!)
    expect(mocks.replace).toHaveBeenCalledWith('/network?tab=discover&q=Master', { scroll: false })

    act(() => { vi.advanceTimersByTime(1000) })
    expect(mocks.replace).toHaveBeenCalledTimes(1)
  })

  it('clears the search when the field is emptied, and keeps the tab parameters', () => {
    render(<NetworkLiveSearch variant="inline" id="network-search-connections" tab="connections" initialQuery="Master" hidden={{ sort: 'name' }} label="Search connections" placeholder="Search by name" />)
    expect(screen.getByRole('button', { name: 'Search' })).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search connections' }), { target: { value: '' } })
    act(() => { vi.advanceTimersByTime(NETWORK_SEARCH_DEBOUNCE_MS) })
    expect(mocks.replace).toHaveBeenCalledWith('/network?tab=connections&sort=name', { scroll: false })
  })

  it('shows a new page query (Clear search) but never resets what is being typed', () => {
    const { rerender } = renderHero('Master')
    const field = screen.getByRole('searchbox', { name: 'Search Sea N Shore members' })
    fireEvent.change(field, { target: { value: 'Master Mar' } })
    act(() => { vi.advanceTimersByTime(NETWORK_SEARCH_DEBOUNCE_MS) })
    rerender(<NetworkLiveSearch variant="hero" id="network-search" tab="discover" initialQuery="Master Mar" label="Search Sea N Shore members" placeholder="Search" />)
    expect(field).toHaveValue('Master Mar')

    rerender(<NetworkLiveSearch variant="hero" id="network-search" tab="discover" initialQuery="" label="Search Sea N Shore members" placeholder="Search" />)
    expect(field).toHaveValue('')
  })

  it('works without JavaScript as a GET form to /network', () => {
    renderHero()
    const form = screen.getByRole('search')
    expect(form).toHaveAttribute('action', '/network')
    expect(form).toHaveAttribute('method', 'get')
    expect(form.querySelector('input[type="hidden"][name="tab"]')).toHaveValue('discover')
  })
})
