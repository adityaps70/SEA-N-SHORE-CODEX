import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FeedMedia, FeedPost } from '../types'
import { toMobilePost } from '@/features/mobile-api/feed'
import { PostMedia } from './post-media'

/**
 * iPhone videos in the feed: a post whose video is still converting shows "being prepared"; one whose conversion
 * failed (including one stuck for more than 30 minutes) tells its author what to do and tells everyone else it isn't
 * available. The app gets the same state as `videoStatus`. A normal MP4 is unchanged.
 */
vi.mock('../pdf-page-renderer', () => ({ renderPdfPage: vi.fn() }))
vi.mock('../photo-tag-actions', () => ({ removeMyPhotoTag: vi.fn() }))

afterEach(() => cleanup())

const path = '00000000-0000-4000-8000-000000000002/00000000-0000-4000-8000-0000000000a1/00000000-0000-4000-8000-0000000000c3.mp4'
const video = (videoConversion?: 'preparing' | 'failed'): FeedMedia => ({
  storagePath: path,
  mimeType: 'video/mp4',
  altText: null,
  signedUrl: `/api/feed-media?path=x${videoConversion ? `&conversion=${videoConversion}` : ''}`,
  ...(videoConversion ? { videoConversion } : {}),
})

describe('a converting iPhone video on the website', () => {
  it('shows that it is being prepared, with no player', () => {
    const { container } = render(<PostMedia media={video('preparing')} authorName="Placeholder Member" />)
    expect(screen.getByTestId('feed-video-conversion')).toHaveAttribute('data-state', 'preparing')
    expect(screen.getByText('This video is being prepared. It usually takes a few minutes.')).toBeInTheDocument()
    expect(container.querySelector('video')).toBeNull()
  })

  it('tells the author what to do when it failed', () => {
    render(<PostMedia media={video('failed')} authorName="Placeholder Member" viewerIsAuthor />)
    expect(screen.getByRole('alert')).toHaveTextContent('This video couldn’t be prepared. Delete this post and post the video again, or post it as an MP4 or WebM video of up to 100 MB.')
  })

  it('tells other members only that it is not available', () => {
    render(<PostMedia media={video('failed')} authorName="Placeholder Member" />)
    expect(screen.getByText('This video isn’t available.')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('plays a normal MP4 as today', () => {
    render(<PostMedia media={video()} authorName="Placeholder Member" />)
    expect(screen.queryByTestId('feed-video-conversion')).toBeNull()
  })
})

describe('a converting iPhone video in the app', () => {
  const post = (media: FeedMedia) => ({
    id: '00000000-0000-4000-8000-0000000000a1',
    category: 'general',
    body: 'Placeholder',
    postType: 'standard',
    createdAt: '2026-12-10T08:00:00.000Z',
    updatedAt: '2026-12-10T08:00:00.000Z',
    author: { id: '00000000-0000-4000-8000-000000000002', slug: 'placeholder.member', fullName: 'Placeholder Member', avatarPath: null, avatarUrl: null, headline: null, rank: null, currentCompany: null },
    media: null,
    mediaItems: [media],
    poll: null,
    reactionCount: 0,
    viewerReaction: null,
    likeCount: 0,
    viewerLiked: false,
    commentCount: 0,
    viewerSaved: false,
    viewerOwns: true,
    comments: [],
  }) as unknown as FeedPost
  const context = { videoUrl: () => '/m/f/x/file.mp4', posters: new Map<string, string>() }

  it('adds videoStatus for a preparing or failed video and nothing for a normal one', () => {
    expect(toMobilePost(post(video('preparing')), context).media[0]).toMatchObject({ kind: 'video', videoStatus: 'preparing' })
    expect(toMobilePost(post(video('failed')), context).media[0]).toMatchObject({ kind: 'video', videoStatus: 'failed' })
    expect(toMobilePost(post(video()), context).media[0]).not.toHaveProperty('videoStatus')
  })
})
