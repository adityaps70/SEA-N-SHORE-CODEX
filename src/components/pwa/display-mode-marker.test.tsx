import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DisplayModeMarker } from './display-mode-marker'

const WRONG = 'sns_display_mode=standalone'
const showAs = (mode: string) => vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === `(display-mode: ${mode})` }))
const clear = () => { document.cookie = 'sns_display_mode=; Max-Age=0; Path=/' }

beforeEach(clear)
afterEach(() => { cleanup(); vi.unstubAllGlobals(); clear() })

describe('Home Screen app marker cookie', () => {
  it.each(['browser', 'fullscreen'])('is never set in a tab shown as "%s", and a wrong one from before is removed', (mode) => {
    showAs(mode)
    render(<DisplayModeMarker />)
    expect(document.cookie).not.toContain('sns_display_mode')
    cleanup()
    document.cookie = `${WRONG}; Path=/`
    expect(document.cookie).toContain(WRONG)
    render(<DisplayModeMarker />)
    expect(document.cookie).not.toContain('sns_display_mode')
  })

  it('is still set in the installed app', () => {
    showAs('standalone')
    render(<DisplayModeMarker />)
    expect(document.cookie).toContain(WRONG)
  })
})
