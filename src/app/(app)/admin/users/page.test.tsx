import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminUserSummary } from '@/features/admin/repository'

const mocks = vi.hoisted(() => ({
  requireAwsUser: vi.fn(),
  searchUsers: vi.fn(),
  countUsers: vi.fn(),
  memberCountries: vi.fn(async () => new Map()),
}))

// Round GP (Part C): pages check access through requireAdminAccess; here it follows the existing mock above.
vi.mock('@/features/admin/admin-access', async () => {
  const auth = await import('@/features/auth/aws-queries')
  // Like the real gate: anyone who is not an administrator gets the not-found page.
  return {
    requireAdminAccess: async () => {
      try {
        return { kind: 'platform', user: await auth.requireAwsUser() }
      } catch (error) {
        if (error instanceof Error && error.message === 'admin_forbidden') (await import('next/navigation')).notFound()
        throw error
      }
    },
  }
})
vi.mock('@/features/auth/aws-queries', () => ({ requireAwsUser: mocks.requireAwsUser }))
vi.mock('@/lib/aws/storage', () => ({
  createMediaReadUrl: vi.fn(async (key: string) => `https://media.example/${key}?signed`),
}))
vi.mock('@/features/admin/repository', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/features/admin/repository')>()
  return {
    ...original,
    adminRepository: {
      searchUsers: mocks.searchUsers,
      countUsers: mocks.countUsers,
    },
  }
})

vi.mock('@/features/countries/admin-country-repository', () => ({
  adminCountryRepository: { memberCountries: mocks.memberCountries },
}))

import AdminUsersPage from './page'

const deletedRecord: AdminUserSummary = {
  id: '55555555-5555-4555-8555-555555555555',
  fullName: 'Deleted member',
  slug: null,
  headline: null,
  email: null,
  cognitoSubject: null,
  status: 'deletion_requested',
  isAdministrator: false,
  createdAt: '2026-07-01T10:00:00.000Z',
  updatedAt: '2026-09-23T10:00:00.000Z',
  loginMethods: 0,
  loginKinds: [],
  isTestAccount: false,
}

afterEach(() => {
  cleanup()
})

describe('/admin/users', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAwsUser.mockResolvedValue({ id: 'admin-1', cognitoSub: 'admin-sub', email: 'admin@example.com' })
    mocks.searchUsers.mockResolvedValue([])
    mocks.countUsers.mockResolvedValue(0)
  })

  it('shows the total user count and "Page X of Y", counting with the same filters as the list', async () => {
    const member: AdminUserSummary = { ...deletedRecord, id: 'u-1', fullName: 'Meera Kulkarni', slug: 'meera-k', email: 'meera@example.net', status: 'active' }
    mocks.searchUsers.mockResolvedValue(Array.from({ length: 26 }, (_, index) => ({ ...member, id: `u-${index}` })))
    mocks.countUsers.mockResolvedValue(1234)

    render(await AdminUsersPage({ searchParams: Promise.resolve({ q: 'meera', status: 'active', size: '25', page: '2' }) }))

    expect(mocks.searchUsers).toHaveBeenCalledWith('admin-1', { query: 'meera', status: 'active', limit: 26, offset: 25 })
    expect(mocks.countUsers).toHaveBeenCalledWith('admin-1', { query: 'meera', status: 'active' })
    expect(screen.getByText(/1,234 users found · Page 2 of 50/)).toBeInTheDocument()
    const pages = screen.getByRole('navigation', { name: 'User list pages' })
    expect(within(pages).getByRole('link', { name: 'Page 50' })).toHaveAttribute('href', '/admin/users?q=meera&status=active&size=25&page=50')
    expect(within(pages).getByText('2')).toHaveAttribute('aria-current', 'page')
    const sizes = screen.getByRole('navigation', { name: 'Users per page' })
    expect(within(sizes).getByRole('link', { name: '100' })).toHaveAttribute('href', '/admin/users?q=meera&status=active&size=100')
    expect(screen.getByLabelText('Go to page')).toHaveAttribute('max', '50')
  })

  it('lists a member with several sign-ins once and says how many sign-in methods they have', async () => {
    const member: AdminUserSummary = {
      ...deletedRecord,
      id: 'u-multi',
      fullName: 'Aditya pratap singh',
      slug: 'aditya',
      email: 'member@example.net',
      status: 'active',
      loginMethods: 3,
      loginKinds: ['email', 'google'],
    }
    mocks.searchUsers.mockResolvedValue([member])
    mocks.countUsers.mockResolvedValue(1)

    render(await AdminUsersPage({ searchParams: Promise.resolve({ q: 'member@example' }) }))

    // Desktop table row and phone card: one person, each shown once.
    expect(screen.getAllByText('Aditya pratap singh')).toHaveLength(2)
    expect(screen.getAllByText('3 sign-in methods: Email, Google')).toHaveLength(2)
    expect(screen.getByText(/1 user found/)).toBeInTheDocument()
  })

  it('falls back to 50 per page for an unknown ?size=', async () => {
    render(await AdminUsersPage({ searchParams: Promise.resolve({ size: '7' }) }))
    expect(mocks.searchUsers).toHaveBeenCalledWith('admin-1', { query: '', status: 'all', limit: 51, offset: 0 })
    expect(screen.getByText(/0 users · Page 1 of 1/)).toBeInTheDocument()
  })

  it('treats permanently deleted profiles as audit records rather than manageable users', async () => {
    mocks.searchUsers.mockResolvedValueOnce([deletedRecord])

    render(await AdminUsersPage({
      searchParams: Promise.resolve({ status: 'deletion_requested' }),
    }))

    expect(mocks.searchUsers).toHaveBeenCalledWith('admin-1', {
      query: '',
      status: 'deletion_requested',
      limit: 51,
      offset: 0,
    })
    expect(screen.getByRole('heading', { name: 'Deleted account records' })).toBeInTheDocument()
    expect(screen.getByText(/retained only so moderation history and integrity records remain traceable/i)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'View deletion record' })).toHaveAttribute(
      'href',
      '/admin/users/55555555-5555-4555-8555-555555555555',
    )
    expect(screen.queryByRole('link', { name: 'Manage user' })).not.toBeInTheDocument()
  })

  it('labels the normal queue as user accounts and keeps deletion records separate', async () => {
    render(await AdminUsersPage({ searchParams: Promise.resolve({}) }))

    expect(screen.getByRole('heading', { name: 'User accounts' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Deletion records' })).toBeInTheDocument()
  })

  it('can hide accounts that look like automated test accounts', async () => {
    const realMember: AdminUserSummary = { ...deletedRecord, id: 'u-real', fullName: 'Meera Kulkarni', slug: 'meera-k', email: 'meera@example.net', status: 'active' }
    const testMember: AdminUserSummary = { ...deletedRecord, id: 'u-test', fullName: 'E2E Recruiter 1', slug: 'e2e-recruiter-1', email: 'sea-n-shore-e2e-1@example.com', status: 'active' }
    mocks.searchUsers.mockResolvedValue([realMember, testMember])

    render(await AdminUsersPage({ searchParams: Promise.resolve({}) }))
    // Desktop table row and phone card.
    expect(screen.getAllByText('E2E Recruiter 1')).toHaveLength(2)
    expect(screen.getByRole('link', { name: 'Hide them' })).toHaveAttribute('href', '/admin/users?test=hide')
    cleanup()

    render(await AdminUsersPage({ searchParams: Promise.resolve({ test: 'hide', status: 'active' }) }))
    expect(screen.queryByText('E2E Recruiter 1')).not.toBeInTheDocument()
    expect(screen.getAllByText('Meera Kulkarni')).toHaveLength(2)
    expect(screen.getByRole('link', { name: 'Show them' })).toHaveAttribute('href', '/admin/users?status=active')
    expect(screen.getByRole('link', { name: 'Suspended' })).toHaveAttribute('href', '/admin/users?status=suspended&test=hide')
  })

  it('shows each member’s profile photo, with initials when there is none', async () => {
    const withPhoto: AdminUserSummary = { ...deletedRecord, id: 'u-photo', fullName: 'Meera Kulkarni', slug: 'meera-k', email: 'meera@example.net', status: 'active', avatarPath: 'profiles/u-photo/avatar-1.jpg' }
    const withoutPhoto: AdminUserSummary = { ...deletedRecord, id: 'u-plain', fullName: 'Arjun Rao', slug: 'arjun-rao', email: 'arjun@example.net', status: 'active', avatarPath: null }
    mocks.searchUsers.mockResolvedValue([withPhoto, withoutPhoto])

    const { container } = render(await AdminUsersPage({ searchParams: Promise.resolve({}) }))

    const photos = container.querySelectorAll('tbody img')
    expect(photos).toHaveLength(1)
    expect(photos[0]).toHaveAttribute('src', 'https://media.example/profiles/u-photo/avatar-1.jpg?signed')
    expect(photos[0]).toHaveClass('rounded-full')
    expect(within(container.querySelector('tbody') as HTMLElement).getByText('AR')).toBeInTheDocument()
  })

  it('gives photo-less members the site-wide initials: first and last word, brackets ignored (owner, 21 Dec)', async () => {
    const tutorial: AdminUserSummary = { ...deletedRecord, id: 'u-tutorial', fullName: 'Demo Seafarer (Tutorial)', slug: 'demo-seafarer', email: 'demo@example.net', status: 'active', avatarPath: null }
    const threeWords: AdminUserSummary = { ...deletedRecord, id: 'u-three', fullName: 'Placeholder middle member', slug: 'placeholder-m', email: 'pm@example.net', status: 'active', avatarPath: null }
    mocks.searchUsers.mockResolvedValue([tutorial, threeWords])

    const { container } = render(await AdminUsersPage({ searchParams: Promise.resolve({}) }))

    const table = within(container.querySelector('tbody') as HTMLElement)
    expect(table.getByText('DS')).toBeInTheDocument()
    expect(table.getByText('PM')).toBeInTheDocument()
    expect(table.queryByText('D(')).not.toBeInTheDocument()
  })

  it('renders phones a card list (name first, role and status as label/value, actions in a "…" sheet) and keeps the table for desktop', async () => {
    const admin: AdminUserSummary = { ...deletedRecord, id: 'u-admin', fullName: 'Prakhar Pathak', slug: 'prakhar-pathak', headline: 'Seafarer', email: 'prakhar@example.net', status: 'active', isAdministrator: true }
    const member: AdminUserSummary = { ...deletedRecord, id: 'u-member', fullName: 'Rinki Mukharjee', slug: 'rinki', headline: 'Shore professional', email: 'rinki@example.net', status: 'suspended' }
    mocks.searchUsers.mockResolvedValue([admin, member])

    const { container } = render(await AdminUsersPage({ searchParams: Promise.resolve({}) }))

    expect(container.querySelector('table')?.parentElement).toHaveClass('max-md:hidden')
    const list = screen.getByRole('list', { name: 'User accounts' })
    expect(list).toHaveClass('md:hidden')
    const [first, second] = within(list).getAllByRole('listitem')
    expect(within(first).getByRole('link', { name: 'Prakhar Pathak' })).toHaveAttribute('href', '/admin/users/u-admin')
    expect(within(first).getByText('Seafarer · @prakhar-pathak')).toBeInTheDocument()
    expect(within(first).getByText('Role').nextElementSibling).toHaveTextContent('Admin')
    expect(within(first).getByText('Status').nextElementSibling).toHaveTextContent('Active')
    expect(within(second).getByText('Role').nextElementSibling).toHaveTextContent('Member')
    expect(within(second).getByText('Status').nextElementSibling).toHaveTextContent('Suspended')

    fireEvent.click(within(first).getByRole('button', { name: 'Actions for Prakhar Pathak' }))
    const sheet = screen.getByRole('dialog', { name: 'Prakhar Pathak' })
    expect(within(sheet).getByRole('menuitem', { name: 'Manage user' })).toHaveAttribute('href', '/admin/users/u-admin')
    expect(within(sheet).getByRole('menuitem', { name: 'View public profile' })).toHaveAttribute('href', '/people/prakhar-pathak')
  })

  it('pages through users 50 at a time and keeps the filters in the page links', async () => {
    const many = Array.from({ length: 51 }, (_, index): AdminUserSummary => ({
      ...deletedRecord, id: `u-${index}`, fullName: `Member ${index}`, slug: `member-${index}`, email: `m${index}@example.net`, status: 'active',
    }))
    mocks.searchUsers.mockResolvedValue(many)
    mocks.countUsers.mockResolvedValue(151)

    render(await AdminUsersPage({ searchParams: Promise.resolve({ status: 'active', page: '2' }) }))

    expect(mocks.searchUsers).toHaveBeenCalledWith('admin-1', { query: '', status: 'active', limit: 51, offset: 50 })
    expect(screen.queryByText('Member 50')).not.toBeInTheDocument()
    const pages = screen.getByRole('navigation', { name: 'User list pages' })
    expect(pages).toHaveTextContent('Page 2')
    expect(screen.getByRole('link', { name: 'Previous' })).toHaveAttribute('href', '/admin/users?status=active')
    expect(screen.getByRole('link', { name: 'Next' })).toHaveAttribute('href', '/admin/users?status=active&page=3')
    expect(screen.getByText(/151 users · Page 2 of 4/)).toBeInTheDocument()
  })
})
