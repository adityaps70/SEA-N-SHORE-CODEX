import { describe, expect, it } from 'vitest'
import { faqGroups } from '@/components/marketing/faq/faq-data'
import {
  HELP_VIDEO_KEY_PREFIX,
  HELP_VIDEO_PLACEHOLDER,
  HELP_VIDEO_SLOT_COUNT,
  HELP_VIDEO_SLOTS,
  configuredHelpVideos,
  findConfiguredHelpVideo,
  helpVideoAnchorId,
  helpVideoAssetPath,
  helpVideoHref,
  helpVideoIsoDuration,
  helpVideoSlotProblems,
  helpVideoSpokenLength,
  withHelpVideoLinks,
  type HelpVideoSlot,
} from './how-to-videos'

const ready: HelpVideoSlot = {
  slug: 'create-your-profile',
  title: 'Create your profile',
  description: 'Sign up, confirm your email and fill in your Maritime Passport.',
  length: '2:45',
  videoKey: 'help-videos/create-your-profile.mp4',
  posterKey: 'help-videos/create-your-profile.jpg',
  captionsKey: 'help-videos/create-your-profile.vtt',
  faqIds: ['register-seafarer', 'maritime-passport'],
  showsTrialOrPayment: false,
}

// A slot as it was before the owner filled it in.
const placeholder: HelpVideoSlot = {
  slug: 'tutorial-1',
  title: `${HELP_VIDEO_PLACEHOLDER} Title of tutorial video 1`,
  description: `${HELP_VIDEO_PLACEHOLDER} One or two sentences on what tutorial video 1 shows.`,
  length: '0:00',
  videoKey: '',
  posterKey: '',
  captionsKey: '',
  faqIds: [],
  showsTrialOrPayment: false,
}

describe('how-to video slots (the data the owner fills in)', () => {
  it('has seven slots with unique, URL-safe slugs', () => {
    expect(HELP_VIDEO_SLOTS).toHaveLength(HELP_VIDEO_SLOT_COUNT)
    expect(HELP_VIDEO_SLOT_COUNT).toBe(7)
    const slugs = HELP_VIDEO_SLOTS.map((slot) => slot.slug)
    expect(new Set(slugs).size).toBe(slugs.length)
    for (const slug of slugs) expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  })

  it('fills in every slot that has a video: real title, description and length, keys under help-videos/', () => {
    for (const slot of HELP_VIDEO_SLOTS.filter((candidate) => candidate.videoKey.trim())) {
      expect(helpVideoSlotProblems(slot), slot.slug).toEqual([])
    }
  })

  it('has all seven of the owner\u2019s videos filled in, each with a poster of the same name and no captions', () => {
    expect(configuredHelpVideos().map((slot) => slot.slug)).toEqual([
      'make-your-profile',
      'create-an-organisation',
      'organisation-approval',
      'team-roles',
      'post-jobs-and-events',
      'apply-for-jobs',
      'connect-and-message',
    ])
    for (const slot of HELP_VIDEO_SLOTS) {
      expect(slot.videoKey).toBe(`help-videos/${slot.slug}.mp4`)
      expect(slot.posterKey).toBe(`help-videos/${slot.slug}.jpg`)
      expect(slot.captionsKey).toBe('')
      expect(slot.faqIds.length).toBeGreaterThan(0)
      expect(slot.showsTrialOrPayment).toBe(false)
    }
  })

  it('links only FAQ answers that exist', () => {
    const ids = new Set(faqGroups().flatMap((group) => group.items.map((item) => item.id)))
    for (const slot of HELP_VIDEO_SLOTS) for (const id of slot.faqIds) expect(ids.has(id), `${slot.slug} → ${id}`).toBe(true)
  })

  it('never commits a video file: keys point at the media bucket, not at /public', () => {
    for (const slot of HELP_VIDEO_SLOTS) {
      for (const key of [slot.videoKey, slot.posterKey, slot.captionsKey].filter(Boolean)) expect(key.startsWith(HELP_VIDEO_KEY_PREFIX)).toBe(true)
    }
  })
})

describe('configuredHelpVideos', () => {
  it('shows nothing while every key is empty (the placeholders never reach the page)', () => {
    expect(placeholder.title).toContain(HELP_VIDEO_PLACEHOLDER)
    expect(placeholder.videoKey).toBe('')
    expect(configuredHelpVideos([placeholder])).toEqual([])
    expect(helpVideoSlotProblems(placeholder)).toEqual(expect.arrayContaining(['videoKey missing', 'title', 'description', 'length']))
  })

  it('keeps only fully filled-in slots, in list order', () => {
    const second = { ...ready, slug: 'post-a-job', videoKey: 'help-videos/post-a-job.mp4' }
    expect(configuredHelpVideos([ready, placeholder, second]).map((slot) => slot.slug)).toEqual(['create-your-profile', 'post-a-job'])
    expect(findConfiguredHelpVideo('post-a-job', [ready, placeholder, second])).toBe(second)
    expect(findConfiguredHelpVideo(placeholder.slug, [ready, placeholder, second])).toBeNull()
  })

  it('hides a slot whose key is set but whose text is still a placeholder or whose keys are malformed', () => {
    expect(configuredHelpVideos([{ ...placeholder, videoKey: 'help-videos/one.mp4' }])).toEqual([])
    expect(helpVideoSlotProblems({ ...ready, length: '0:00' })).toEqual(['length'])
    expect(helpVideoSlotProblems({ ...ready, length: '2:75' })).toEqual(['length'])
    expect(helpVideoSlotProblems({ ...ready, videoKey: 'profiles/someone/video.mp4' })).toEqual(['videoKey'])
    expect(helpVideoSlotProblems({ ...ready, videoKey: 'help-videos/../secret.mp4' })).toEqual(['videoKey'])
    expect(helpVideoSlotProblems({ ...ready, videoKey: 'help-videos/clip.mov' })).toEqual(['videoKey'])
    expect(helpVideoSlotProblems({ ...ready, posterKey: 'help-videos/poster.gif' })).toEqual(['posterKey'])
    expect(helpVideoSlotProblems({ ...ready, captionsKey: 'help-videos/captions.srt' })).toEqual(['captionsKey'])
    expect(helpVideoSlotProblems({ ...ready, slug: 'Bad Slug' })).toEqual(['slug'])
    // Poster and captions are optional.
    expect(helpVideoSlotProblems({ ...ready, posterKey: '', captionsKey: '' })).toEqual([])
  })
})

describe('lengths, deep links and asset paths', () => {
  it('reads m:ss lengths for <time> and screen readers', () => {
    expect(helpVideoIsoDuration('2:45')).toBe('PT2M45S')
    expect(helpVideoIsoDuration('12:05')).toBe('PT12M5S')
    expect(helpVideoSpokenLength('2:45')).toBe('2 minutes 45 seconds')
    expect(helpVideoSpokenLength('1:00')).toBe('1 minute')
    expect(helpVideoSpokenLength('0:31')).toBe('31 seconds')
    expect(helpVideoIsoDuration('abc')).toBeNull()
  })

  it('anchors each video at /help#video-<slug> and loads it from this site', () => {
    expect(helpVideoAnchorId('post-a-job')).toBe('video-post-a-job')
    expect(helpVideoHref('post-a-job')).toBe('/help#video-post-a-job')
    expect(helpVideoAssetPath('post-a-job', 'video')).toBe('/api/help-videos/post-a-job/video')
    expect(helpVideoAssetPath('post-a-job', 'captions')).toBe('/api/help-videos/post-a-job/captions')
  })
})

describe('withHelpVideoLinks', () => {
  it('adds "Watch" links only to the answers a configured video lists', () => {
    const groups = withHelpVideoLinks(faqGroups(), [ready])
    const items = groups.flatMap((group) => group.items)
    expect(items.find((item) => item.id === 'register-seafarer')?.videos).toEqual([{ href: '/help#video-create-your-profile', title: 'Create your profile' }])
    expect(items.find((item) => item.id === 'maritime-passport')?.videos).toHaveLength(1)
    expect(items.filter((item) => item.videos).map((item) => item.id).sort()).toEqual(['maritime-passport', 'register-seafarer'])
  })

  it('leaves the FAQ untouched with no configured video', () => {
    const groups = faqGroups()
    expect(withHelpVideoLinks(groups, [])).toBe(groups)
    expect(withHelpVideoLinks(groups, configuredHelpVideos([placeholder])).flatMap((group) => group.items).some((item) => item.videos)).toBe(false)
  })
})
