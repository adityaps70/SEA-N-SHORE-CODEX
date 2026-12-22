import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import EventNotFound from './events/[eventId]/not-found'
import JobNotFound from './jobs/[id]/not-found'
import PublicNotFound from './not-found'

afterEach(() => cleanup())

describe('not-found wording for jobs and events', () => {
  it('says a missing job is no longer available, and links to the jobs list', () => {
    render(<JobNotFound />)

    expect(screen.getByRole('heading', { level: 1, name: 'This job is no longer available.' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Browse jobs' })).toHaveAttribute('href', '/jobs')
    expect(document.body).not.toHaveTextContent(/profile|certificate/i)
  })

  it('says a missing event is not available, and links to events', () => {
    render(<EventNotFound />)

    expect(screen.getByRole('heading', { level: 1, name: 'This event is not available.' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Browse events' })).toHaveAttribute('href', '/events')
    expect(document.body).not.toHaveTextContent(/profile|certificate/i)
  })

  it('keeps the profile and certificate wording for the rest of the public pages', () => {
    render(<PublicNotFound />)

    expect(screen.getByRole('heading', { level: 1, name: 'This profile or certificate is not available.' })).toBeInTheDocument()
  })
})
