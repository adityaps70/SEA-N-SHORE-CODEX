import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ push: vi.fn() }))

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }))

import { NO_REPORT_FILTERS } from '../report-rules'
import { TrainingReportFilters } from './training-report-filters'

const BRIDGE = '33333333-3333-4333-8333-333333333333'
const CARGO = '44444444-4444-4444-8444-444444444444'
const options = {
  courses: [{ id: BRIDGE, title: 'Placeholder Bridge Procedures' }, { id: CARGO, title: 'Placeholder Cargo Handling' }],
  vessels: ['MV Placeholder One', 'MV Placeholder Two'],
  ranks: ['Bosun', 'Master'],
}

afterEach(() => cleanup())
beforeEach(() => vi.clearAllMocks())

function select(name: string) {
  return screen.getByRole('combobox', { name }) as HTMLSelectElement
}

describe('TrainingReportFilters', () => {
  it('offers every course, status, vessel and rank, with nothing chosen and no clear button', () => {
    render(<TrainingReportFilters slug="placeholder-marine" filters={NO_REPORT_FILTERS} options={options} />)

    expect([...select('Course').options].map((option) => option.textContent)).toEqual(['All courses', 'Placeholder Bridge Procedures', 'Placeholder Cargo Handling'])
    expect([...select('Status').options].map((option) => option.textContent)).toEqual(['Any status', 'Not started', 'Not in a class yet', 'In progress', 'Completed', 'Not sharing'])
    expect([...select('Vessel').options].map((option) => option.value)).toEqual(['', 'MV Placeholder One', 'MV Placeholder Two'])
    expect([...select('Rank').options].map((option) => option.value)).toEqual(['', 'Bosun', 'Master'])
    for (const name of ['Course', 'Status', 'Vessel', 'Rank']) expect(select(name).value).toBe('')
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
  })

  it('opens the first page with each new filter, keeping the others', () => {
    render(<TrainingReportFilters slug="placeholder-marine" filters={{ ...NO_REPORT_FILTERS, vessel: 'MV Placeholder One' }} options={options} />)
    expect(select('Vessel').value).toBe('MV Placeholder One')

    fireEvent.change(select('Course'), { target: { value: CARGO } })
    expect(mocks.push).toHaveBeenLastCalledWith(`/organizations/placeholder-marine/training?view=report&course=${CARGO}&vessel=MV+Placeholder+One`, { scroll: false })

    fireEvent.change(select('Status'), { target: { value: 'not_sharing' } })
    expect(mocks.push).toHaveBeenLastCalledWith('/organizations/placeholder-marine/training?view=report&status=not_sharing&vessel=MV+Placeholder+One', { scroll: false })

    fireEvent.change(select('Status'), { target: { value: 'not_in_class' } })
    expect(mocks.push).toHaveBeenLastCalledWith('/organizations/placeholder-marine/training?view=report&status=not_in_class&vessel=MV+Placeholder+One', { scroll: false })

    fireEvent.change(select('Rank'), { target: { value: 'Bosun' } })
    expect(mocks.push).toHaveBeenLastCalledWith('/organizations/placeholder-marine/training?view=report&vessel=MV+Placeholder+One&rank=Bosun', { scroll: false })

    fireEvent.change(select('Vessel'), { target: { value: '' } })
    expect(mocks.push).toHaveBeenLastCalledWith('/organizations/placeholder-marine/training?view=report', { scroll: false })
  })

  it('shows the chosen filters and clears them all at once', () => {
    render(<TrainingReportFilters slug="placeholder-marine" filters={{ courseId: BRIDGE, status: 'completed', vessel: 'MV Placeholder Two', rank: 'Master' }} options={options} />)
    expect(select('Course').value).toBe(BRIDGE)
    expect(select('Status').value).toBe('completed')
    expect(select('Rank').value).toBe('Master')

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(mocks.push).toHaveBeenCalledWith('/organizations/placeholder-marine/training?view=report', { scroll: false })
  })

  it('keeps a filter value that is no longer offered selectable, so it can be cleared', () => {
    render(<TrainingReportFilters slug="placeholder-marine" filters={{ ...NO_REPORT_FILTERS, vessel: 'MV Old Name', courseId: '55555555-5555-4555-8555-555555555555' }} options={options} />)
    expect(select('Vessel').value).toBe('MV Old Name')
    expect(select('Course').selectedOptions[0]!.textContent).toBe('Course no longer in the report')
  })
})
