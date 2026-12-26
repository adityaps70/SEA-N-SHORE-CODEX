import { describe, expect, it } from 'vitest'
import { incidentMinutes } from './incident-repository'

// Owner, 26 Dec: the card and the app route show the video length to the nearest minute, not rounded up.
describe('incidentMinutes', () => {
  it('rounds to the nearest minute', () => {
    expect(incidentMinutes({ videoCount: 1, durationSeconds: 602 })).toBe(10) // 10:02, the Yangze 7 video
    expect(incidentMinutes({ videoCount: 1, durationSeconds: 629 })).toBe(10)
    expect(incidentMinutes({ videoCount: 1, durationSeconds: 630 })).toBe(11)
    expect(incidentMinutes({ videoCount: 2, durationSeconds: 360 })).toBe(6)
  })

  it('never shows 0 min for a short video', () => {
    expect(incidentMinutes({ videoCount: 1, durationSeconds: 20 })).toBe(1)
  })

  it('is null when the length is unknown or there is no video', () => {
    expect(incidentMinutes({ videoCount: 1, durationSeconds: null })).toBeNull()
    expect(incidentMinutes({ videoCount: 0, durationSeconds: 600 })).toBeNull()
    expect(incidentMinutes(null)).toBeNull()
  })
})
