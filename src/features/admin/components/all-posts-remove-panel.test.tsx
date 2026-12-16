import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  removePostFromAllPosts: vi.fn(async (input: { postId: string; reason: string }): Promise<{ ok: true } | { ok: false; error: string }> => {
    void input
    return { ok: true }
  }),
  refresh: vi.fn(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }) }))
vi.mock('../all-posts-actions', () => ({ removePostFromAllPosts: mocks.removePostFromAllPosts }))

const { AllPostsRemovePanel } = await import('./all-posts-remove-panel')

const postId = '11111111-1111-4111-8111-111111111111'

afterEach(() => cleanup())

describe('AllPostsRemovePanel', () => {
  beforeEach(() => vi.clearAllMocks())

  it('opens a reason box first, so one click never removes a post', () => {
    render(<AllPostsRemovePanel postId={postId} />)
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Remove…/ }))
    expect(screen.getByLabelText('Reason for removal (moderator note)')).toBeInTheDocument()
    expect(mocks.removePostFromAllPosts).not.toHaveBeenCalled()
  })

  it('needs a reason before removing', async () => {
    render(<AllPostsRemovePanel postId={postId} />)
    fireEvent.click(screen.getByRole('button', { name: /Remove…/ }))
    fireEvent.click(screen.getByRole('button', { name: /Remove post/ }))
    expect(await screen.findByRole('status')).toHaveTextContent('Add a moderation note before removing this post.')
    expect(mocks.removePostFromAllPosts).not.toHaveBeenCalled()
  })

  it('removes with the reason through the server action and refreshes the list', async () => {
    render(<AllPostsRemovePanel postId={postId} />)
    fireEvent.click(screen.getByRole('button', { name: /Remove…/ }))
    fireEvent.change(screen.getByLabelText('Reason for removal (moderator note)'), { target: { value: 'Placeholder spam.' } })
    fireEvent.click(screen.getByRole('button', { name: /Remove post/ }))
    await waitFor(() => expect(mocks.removePostFromAllPosts).toHaveBeenCalledWith({ postId, reason: 'Placeholder spam.' }))
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled())
    expect(screen.getByRole('status')).toHaveTextContent('Post removed. It is in Deleted content for 30 days.')
  })

  it('shows the server’s refusal and keeps the reason', async () => {
    mocks.removePostFromAllPosts.mockResolvedValueOnce({ ok: false, error: 'This post has already been removed. It is in Deleted content.' })
    render(<AllPostsRemovePanel postId={postId} />)
    fireEvent.click(screen.getByRole('button', { name: /Remove…/ }))
    fireEvent.change(screen.getByLabelText('Reason for removal (moderator note)'), { target: { value: 'Placeholder spam.' } })
    fireEvent.click(screen.getByRole('button', { name: /Remove post/ }))
    expect(await screen.findByText('This post has already been removed. It is in Deleted content.')).toBeInTheDocument()
    expect(screen.getByLabelText('Reason for removal (moderator note)')).toHaveValue('Placeholder spam.')
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it('can be closed without removing', () => {
    render(<AllPostsRemovePanel postId={postId} />)
    fireEvent.click(screen.getByRole('button', { name: /Remove…/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(mocks.removePostFromAllPosts).not.toHaveBeenCalled()
  })
})
