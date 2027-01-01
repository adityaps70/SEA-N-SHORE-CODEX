import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { IncidentCardData } from '../incident-repository'
import { IncidentCard } from './incident-card'

const FORBIDDEN = /\b(course|courses|enrol|enroll|enrolment|enrollment|trainer|level|certificate|recorded|free|view)\b/i
const incident: IncidentCardData = {
  id: 'incident-1',
  slug: 'yangze-7-miss-peggy-collision',
  title: 'A very long made-up incident title that goes on and on so that it would need more than two lines on a card',
  intro: 'Intro',
  thumbnailPath: 'learning/made-up/cover.jpg',
  minutes: 10,
  facts: { incidentType: 'Collision', place: 'Houston, USA', date: { iso: '2024-07-19', label: '19 July 2024', month: 'July 2024', shortMonth: 'Jul 2024' } },
  publishedAt: '2026-12-21T00:00:00.000Z',
}

afterEach(() => cleanup())

describe('IncidentCard (owner\'s mockup, 26 Dec)', () => {
  it('shows only the cover with a play button and minutes, the type, the title (two lines) and place and month, as one link', () => {
    const { container } = render(<IncidentCard incident={incident} />)
    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(1)
    const link = links[0]!
    expect(link).toHaveAttribute('href', '/learn/incidents/yangze-7-miss-peggy-collision')
    expect(link).toHaveAccessibleName(`${incident.title}, Collision, Houston, Jul 2024, 10 min video`)
    expect(container.querySelector('.aspect-video img')).toHaveAttribute('src', '/api/learning-media/learning/made-up/cover.jpg')
    expect(within(link).getByTestId('incident-minutes')).toHaveTextContent('10 min')
    expect(within(link).getByText('Collision')).toHaveClass('text-amber-800')
    expect(within(link).getByRole('heading', { level: 3 })).toHaveClass('line-clamp-2')
    expect(within(link).getByText('Houston, Jul 2024')).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(container.textContent).not.toMatch(FORBIDDEN)
  })

  it('leaves out a missing place, date, type or length, never an empty line', () => {
    const { container } = render(<IncidentCard incident={{ ...incident, minutes: null, thumbnailPath: null, facts: { date: incident.facts.date } }} />)
    expect(screen.getByText('Jul 2024')).toBeInTheDocument()
    expect(screen.queryByTestId('incident-minutes')).not.toBeInTheDocument()
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('link')).toHaveAccessibleName(`${incident.title}, Jul 2024`)
  })
})
