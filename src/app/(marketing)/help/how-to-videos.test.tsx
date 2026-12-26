import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HelpVideoSlot } from '@/features/help/how-to-videos'

// The slots the page reads; each test sets them before importing the page.
const slots = vi.hoisted(() => ({ value: [] as HelpVideoSlot[] }))
vi.mock('@/features/help/how-to-videos', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/help/how-to-videos')>()
  return {
    ...actual,
    get HELP_VIDEO_SLOTS() {
      return slots.value
    },
  }
})

const profile: HelpVideoSlot = {
  slug: 'create-your-profile',
  title: 'Create your profile',
  description: 'Sign up, confirm your email and fill in your Maritime Passport.',
  length: '2:45',
  videoKey: 'help-videos/create-your-profile.mp4',
  posterKey: 'help-videos/create-your-profile.jpg',
  captionsKey: '',
  faqIds: ['register-seafarer', 'maritime-passport'],
  showsTrialOrPayment: false,
}

const unconfigured: HelpVideoSlot = {
  slug: 'post-a-job',
  title: '[placeholder] Title of tutorial video 2',
  description: '[placeholder] One or two sentences on what tutorial video 2 shows.',
  length: '0:00',
  videoKey: '',
  posterKey: '',
  captionsKey: '',
  faqIds: ['post-job'],
  showsTrialOrPayment: false,
}

async function renderHelp() {
  const { default: HelpPage } = await import('./page')
  return render(<HelpPage />)
}

beforeEach(() => vi.resetModules())
afterEach(() => cleanup())

describe('/help how-to videos', () => {
  it('stays hidden with zero configured videos: no section, no chip, no FAQ links, no placeholder text', async () => {
    slots.value = [{ ...unconfigured, faqIds: ['register-seafarer'] }, { ...unconfigured, slug: 'tutorial-3' }]
    const { container } = await renderHelp()
    expect(screen.queryByRole('region', { name: 'How-to videos' })).toBeNull()
    expect(container.querySelector('#how-to-videos')).toBeNull()
    expect(container.querySelector('video')).toBeNull()
    expect(within(screen.getByRole('navigation', { name: 'Jump to' })).queryByRole('link', { name: 'How-to videos' })).toBeNull()
    expect(screen.queryByRole('link', { name: /^Watch/ })).toBeNull()
    expect(container.textContent).not.toContain('[placeholder]')
  })

  it('shows configured videos only, with a jump chip, and links the FAQ answers they list', async () => {
    slots.value = [profile, unconfigured]
    const { container } = await renderHelp()
    const section = screen.getByRole('region', { name: 'How-to videos' })
    expect(within(section).getAllByRole('article')).toHaveLength(1)
    expect(within(section).getByRole('heading', { level: 3, name: 'Create your profile' })).toBeInTheDocument()
    expect(container.textContent).not.toContain('[placeholder]')

    const jump = screen.getByRole('navigation', { name: 'Jump to' })
    expect(within(jump).getByRole('link', { name: 'How-to videos' })).toHaveAttribute('href', '#how-to-videos')

    const faq = screen.getByRole('region', { name: 'Frequently asked questions' })
    expect(within(faq).getByRole('link', { name: 'Watch how-to videos' })).toHaveAttribute('href', '/help#how-to-videos')
    const watch = within(faq).getAllByRole('link', { name: 'Watch: Create your profile' })
    expect(watch).toHaveLength(2)
    for (const link of watch) expect(link).toHaveAttribute('href', '/help#video-create-your-profile')
    expect(watch[0]!.closest('details')).toHaveAttribute('id', 'faq-joining-register-seafarer')
    expect(watch[1]!.closest('details')).toHaveAttribute('id', 'faq-seafarers-maritime-passport')
    // The unconfigured slot lists "post-job", which gets no link.
    expect(container.querySelector('#faq-organizations-post-job a[href^="/help#video-"]')).toBeNull()
  })

  it('every "Watch" link and jump chip lands on an element of the page', async () => {
    slots.value = [profile]
    const { container } = await renderHelp()
    const targets = [...container.querySelectorAll('a[href^="/help#"], a[href="#how-to-videos"]')].map((link) => link.getAttribute('href')!.split('#')[1])
    expect(targets.length).toBeGreaterThan(0)
    for (const id of targets) expect(container.querySelector(`#${id}`), id).not.toBeNull()
    expect(container.querySelector('#video-create-your-profile video source')).toHaveAttribute('src', '/api/help-videos/create-your-profile/video')
  })

  it('keeps the FAQPage structured data to questions and answers', async () => {
    slots.value = [profile]
    const { container } = await renderHelp()
    const data = JSON.parse(container.querySelector('script[type="application/ld+json"]')?.textContent ?? '{}')
    expect(JSON.stringify(data)).not.toContain('/help#video-')
  })
})
