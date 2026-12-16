import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { EMPTY_ALL_POSTS_FILTERS } from '../all-posts/filters'
import { AllPostsFiltersForm } from './all-posts-filters'

const groupId = '11111111-1111-4111-8111-111111111111'
const privateGroupId = '22222222-2222-4222-8222-222222222222'
const companyId = '33333333-3333-4333-8333-333333333333'
const places = {
  communities: [
    { id: groupId, name: 'Placeholder Deck Officers', isPrivate: false, archived: false },
    { id: privateGroupId, name: 'Placeholder Private Engineers', isPrivate: true, archived: true },
  ],
  organizations: [{ id: companyId, name: 'Placeholder Manila Shipping' }],
}

afterEach(() => cleanup())

describe('AllPostsFiltersForm', () => {
  it('is a GET form on /admin/posts with every filter', () => {
    render(<AllPostsFiltersForm filters={EMPTY_ALL_POSTS_FILTERS} places={places} countries={null} />)
    const form = screen.getByRole('form', { name: 'Filter posts' })
    expect(form).toHaveAttribute('method', 'get')
    expect(form).toHaveAttribute('action', '/admin/posts')
    expect(screen.getByLabelText('From (IST)')).toHaveAttribute('name', 'from')
    expect(screen.getByLabelText('To (IST)')).toHaveAttribute('name', 'to')
    expect(within(screen.getByLabelText('Post type')).getAllByRole('option').map((option) => option.textContent)).toEqual(['All types', 'Post', 'Poll', 'Repost'])
    expect(within(screen.getByLabelText('Posted in')).getAllByRole('option').map((option) => option.getAttribute('value'))).toEqual(['', 'home', 'community', 'organization', 'job_share'])
    expect(within(screen.getByLabelText('Reports')).getAllByRole('option').map((option) => option.textContent)).toEqual(['Reported or not', 'Reported', 'Not reported'])
    expect(screen.getByRole('checkbox', { name: 'Has links or phone numbers' })).toHaveAttribute('name', 'contact')
    expect(screen.getByRole('button', { name: 'Apply filters' })).toHaveAttribute('type', 'submit')
    // Nothing to clear yet.
    expect(screen.queryByRole('link', { name: 'Clear filters' })).not.toBeInTheDocument()
  })

  it('lists communities (private and archived marked) and organizations in one picker', () => {
    render(<AllPostsFiltersForm filters={EMPTY_ALL_POSTS_FILTERS} places={places} countries={null} />)
    const picker = screen.getByLabelText('Community or organization')
    expect(picker).toHaveAttribute('name', 'place')
    expect(within(picker).getByRole('group', { name: 'Communities' })).toBeInTheDocument()
    expect(within(picker).getByRole('option', { name: 'Placeholder Private Engineers (private) (archived)' })).toHaveAttribute('value', `community:${privateGroupId}`)
    expect(within(picker).getByRole('option', { name: 'Placeholder Manila Shipping' })).toHaveAttribute('value', `organization:${companyId}`)
  })

  it('offers every country to a platform administrator, and only their own to a country admin', () => {
    const { unmount } = render(<AllPostsFiltersForm filters={EMPTY_ALL_POSTS_FILTERS} places={places} countries={null} />)
    expect(within(screen.getByLabelText('Country')).getAllByRole('option').length).toBeGreaterThan(100)
    unmount()

    render(<AllPostsFiltersForm filters={EMPTY_ALL_POSTS_FILTERS} places={places} countries={['PH', 'SG']} />)
    expect(within(screen.getByLabelText('Country')).getAllByRole('option').map((option) => option.textContent)).toEqual(['All my countries', 'Philippines', 'Singapore'])
  })

  it('shows the filters in use and offers to clear them', () => {
    render(
      <AllPostsFiltersForm
        filters={{ ...EMPTY_ALL_POSTS_FILTERS, from: '2026-12-01', postType: 'poll', postedIn: 'community', groupId: privateGroupId, country: 'PH', hasContact: true, reported: 'yes' }}
        places={places}
        countries={null}
      />,
    )
    expect(screen.getByLabelText('From (IST)')).toHaveValue('2026-12-01')
    expect(screen.getByLabelText('Post type')).toHaveValue('poll')
    expect(screen.getByLabelText('Posted in')).toHaveValue('community')
    expect(screen.getByLabelText('Community or organization')).toHaveValue(`community:${privateGroupId}`)
    expect(screen.getByLabelText('Country')).toHaveValue('PH')
    expect(screen.getByLabelText('Reports')).toHaveValue('yes')
    expect(screen.getByRole('checkbox', { name: 'Has links or phone numbers' })).toBeChecked()
    expect(screen.getByRole('link', { name: 'Clear filters' })).toHaveAttribute('href', '/admin/posts')
  })
})
