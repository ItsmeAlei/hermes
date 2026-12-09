import { describe, expect, it } from 'vitest'

import type { ClientSessionState } from '../../../types'

import { applySessionInfoStatePatch, sessionInfoStatePatch } from './utils'

const fallbackRoute = { model: 'deepseek-v4-flash', primaryModel: 'ag/gemini-4-neon', provider: 'deepseek' }

const slice = (over: Partial<ClientSessionState> = {}): ClientSessionState =>
  ({ fallbackRoute, model: 'ag/gemini-4-neon', provider: 'inferhub', ...over }) as ClientSessionState

describe('session.info and a standing provider fallback', () => {
  it('keeps the fallback while heartbeats restate the pick', () => {
    const state = slice()

    expect(
      applySessionInfoStatePatch(state, sessionInfoStatePatch({ model: 'ag/gemini-4-neon', provider: 'inferhub' }))
        .fallbackRoute
    ).toEqual(fallbackRoute)
  })

  it('drops the fallback when the reported model moves off the pick', () => {
    expect(
      applySessionInfoStatePatch(slice(), sessionInfoStatePatch({ model: 'claude-opus-5-5', provider: 'anthropic' }))
        .fallbackRoute
    ).toBeNull()
    expect(
      applySessionInfoStatePatch(slice(), sessionInfoStatePatch({ model: 'deepseek-v4-flash', provider: 'deepseek' }))
        .fallbackRoute
    ).toBeNull()
  })

  it('ignores frames that carry no model', () => {
    expect(applySessionInfoStatePatch(slice(), sessionInfoStatePatch({ cwd: '/x' })).fallbackRoute).toEqual(
      fallbackRoute
    )
  })
})
