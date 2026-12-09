import { describe, expect, it } from 'vitest'

import { isPrimaryRestoredStatus, parseFallbackSwitchRoute } from './fallback-route'

describe('parseFallbackSwitchRoute', () => {
  it('reads the route a gateway fallback notice moved to', () => {
    expect(
      parseFallbackSwitchRoute(
        '⚠️ Model fallback: ag/gemini-4-neon via inferhub could not respond (rate limit); using deepseek-v4.1-flash via deepseek.'
      )
    ).toEqual({ model: 'deepseek-v4.1-flash', primaryModel: 'ag/gemini-4-neon', provider: 'deepseek' })
  })

  it('keeps the route when a cooldown sentence follows', () => {
    expect(
      parseFallbackSwitchRoute(
        '⚠️ Model fallback: a via x could not respond (rate limit); using b via custom:local. Primary retry eligible in ~30 s; recovery is not guaranteed.'
      )
    ).toMatchObject({ model: 'b', provider: 'custom:local' })
  })

  it('takes the last marker when the quoted error contains one', () => {
    expect(
      parseFallbackSwitchRoute(
        '⚠️ Model fallback: a via x could not respond (provider failure: bad; using z via q.); using b via y.'
      )
    ).toMatchObject({ model: 'b', provider: 'y' })
  })

  it('returns null for text that names no route', () => {
    expect(parseFallbackSwitchRoute('switched to fallback provider')).toBeNull()
  })
})

describe('isPrimaryRestoredStatus', () => {
  it('matches the restore line', () => {
    expect(isPrimaryRestoredStatus('✅ Primary model restored: a via x; fallback b via y is no longer active.')).toBe(
      true
    )
    expect(isPrimaryRestoredStatus('⚠️ Model fallback: a via x could not respond; using b via y.')).toBe(false)
  })
})
