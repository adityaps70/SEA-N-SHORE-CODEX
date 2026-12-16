import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { HelpVideoSlot } from '../how-to-videos'
import { HowToVideosSection } from './how-to-videos-section'

afterEach(() => cleanup())

const profile: HelpVideoSlot = {
  slug: 'create-your-profile',
  title: 'Create your profile',
  description: 'Sign up, confirm your email and fill in your Maritime Passport.',
  length: '2:45',
  videoKey: 'help-videos/create-your-profile.mp4',
  posterKey: 'help-videos/create-your-profile.jpg',
  captionsKey: 'help-videos/create-your-profile.vtt',
  faqIds: ['register-seafarer'],
  showsTrialOrPayment: false,
}

const job: HelpVideoSlot = {
  ...profile,
  slug: 'post-a-job',
  title: 'Post a job',
  description: 'Post a vacancy from your organization page.',
  length: '1:30',
  videoKey: 'help-videos/post-a-job.mp4',
  posterKey: '',
  captionsKey: '',
}

describe('HowToVideosSection', () => {
  it('renders nothing with zero configured videos', () => {
    const { container } = render(<HowToVideosSection videos={[]} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('shows one card per video with its title, description and length', () => {
    render(<HowToVideosSection videos={[profile, job]} />)
    const section = screen.getByRole('region', { name: 'How-to videos' })
    expect(section).toHaveAttribute('id', 'how-to-videos')
    const cards = within(section).getAllByRole('article')
    expect(cards).toHaveLength(2)
    expect(within(cards[0]!).getByRole('heading', { level: 3, name: 'Create your profile' })).toBeInTheDocument()
    expect(within(cards[0]!).getByText('Sign up, confirm your email and fill in your Maritime Passport.')).toBeInTheDocument()
    expect(within(cards[0]!).getByText('2:45')).toHaveAttribute('dateTime', 'PT2M45S')
    expect(within(cards[0]!).getByText('Length: 2 minutes 45 seconds')).toHaveClass('sr-only')
    expect(within(cards[1]!).getByRole('heading', { level: 3, name: 'Post a job' })).toBeInTheDocument()
  })

  it('plays with controls, inline, without autoplay or preloading, from this site', () => {
    const { container } = render(<HowToVideosSection videos={[profile, job]} />)
    const [first, second] = [...container.querySelectorAll('video')]
    expect(first).toHaveAttribute('controls')
    expect(first).toHaveAttribute('preload', 'none')
    expect(first).toHaveAttribute('playsinline')
    expect(first).not.toHaveAttribute('autoplay')
    expect(first).toHaveAttribute('poster', '/api/help-videos/create-your-profile/poster')
    expect(first).toHaveAccessibleName('Create your profile')
    expect(first).toHaveAccessibleDescription('Sign up, confirm your email and fill in your Maritime Passport.')
    expect(first!.querySelector('source')).toHaveAttribute('src', '/api/help-videos/create-your-profile/video')
    expect(first!.querySelector('source')).toHaveAttribute('type', 'video/mp4')
    const track = first!.querySelector('track')
    expect(track).toHaveAttribute('kind', 'captions')
    expect(track).toHaveAttribute('src', '/api/help-videos/create-your-profile/captions')
    expect(track).toHaveAttribute('srclang', 'en')
    // No poster or captions configured: neither is asked for.
    expect(second).not.toHaveAttribute('poster')
    expect(second!.querySelector('track')).toBeNull()
  })

  it('gives each video an anchor for deep links (/help#video-<slug>)', () => {
    const { container } = render(<HowToVideosSection videos={[profile, job]} />)
    expect(container.querySelector('#video-create-your-profile video')).not.toBeNull()
    expect(container.querySelector('#video-post-a-job video')).not.toBeNull()
    expect(container.querySelector('#video-create-your-profile')).toHaveClass('scroll-mt-24')
  })

  it('fits phone widths: one column below the small breakpoint and a full-width 16:9 player', () => {
    const { container } = render(<HowToVideosSection videos={[profile]} />)
    expect(container.querySelector('ul')).toHaveClass('grid', 'sm:grid-cols-2')
    expect(container.querySelector('video')).toHaveClass('w-full', 'aspect-video', 'h-auto')
    expect(container.querySelector('li')).toHaveClass('min-w-0')
  })
})
