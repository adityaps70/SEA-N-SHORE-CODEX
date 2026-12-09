import { render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({ pathname: '/jobs' }))
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname }))

import { PageViewBeacon } from './page-view-beacon'

async function sentBodies(beacon: { mock: { calls: Array<[string, (BodyInit | null)?]> } }) {
  const read = (blob: Blob) => new Promise<string>((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.readAsText(blob)
  })
  return Promise.all(beacon.mock.calls.map(([, blob]) => read(blob as Blob).then((text) => JSON.parse(text))))
}

describe('PageViewBeacon (SEO round 1, item 9)', () => {
  const beacon = vi.fn<(url: string, data?: BodyInit | null) => boolean>(() => true)
  beforeEach(() => {
    nav.pathname = '/jobs'
    beacon.mockClear()
    Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true })
    Object.defineProperty(navigator, 'webdriver', { value: false, configurable: true })
    Object.defineProperty(document, 'referrer', { value: 'https://www.google.com/', configurable: true })
  })
  afterEach(() => vi.restoreAllMocks())

  it('sends each page once, with the referrer only on the first', async () => {
    const { rerender } = render(<PageViewBeacon />)
    nav.pathname = '/learn'
    rerender(<PageViewBeacon />)
    expect(beacon).toHaveBeenCalledTimes(2)
    expect(beacon.mock.calls[0]![0]).toBe('/api/metrics/page-view')
    expect(await sentBodies(beacon)).toEqual([{ p: '/jobs', r: 'https://www.google.com/' }, { p: '/learn', r: '' }])
    expect(document.cookie).toBe('')
  })

  it('does not count automated browsers', () => {
    Object.defineProperty(navigator, 'webdriver', { value: true, configurable: true })
    render(<PageViewBeacon />)
    expect(beacon).not.toHaveBeenCalled()
  })
})
