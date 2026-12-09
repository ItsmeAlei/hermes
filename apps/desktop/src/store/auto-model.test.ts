import type { ModelOptionProvider } from '@hermes/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { queryClient } from '@/lib/query-client'

import {
  $autoModelPicks,
  applyAutoModelForTurn,
  autoModelPool,
  leaveAutoModel,
  setAutoModelEnabled
} from './auto-model'
import { $activeSessionId, $currentModel, $currentProvider } from './session'

const provider = (slug: string, models: string[], extra: Partial<ModelOptionProvider> = {}): ModelOptionProvider => ({
  slug,
  name: slug,
  models,
  authenticated: true,
  ...extra
})

const catalog = [
  provider('a', ['chat-mini', 'big-pro', 'coder-max'], {
    capabilities: {
      'big-pro': { fast: false, reasoning: true },
      'coder-max': { fast: false, reasoning: true }
    }
  }),
  provider('b', ['other-mini'], { authenticated: false })
]

afterEach(() => {
  setAutoModelEnabled(false)
  $autoModelPicks.set({})
  queryClient.clear()
})

describe('autoModelPool', () => {
  it('uses Favorites when two or more resolve, skipping unreachable providers', () => {
    const pool = autoModelPool(catalog, 'a', ['a::big-pro', 'b::other-mini', 'a::chat-mini'], null)

    expect(pool.map(c => `${c.provider}::${c.model}`)).toEqual(['a::big-pro', 'a::chat-mini'])
  })

  it('falls back to the current provider shortlist', () => {
    const pool = autoModelPool(catalog, 'a', ['a::big-pro'], null)

    expect(pool.map(c => c.model)).toEqual(['chat-mini', 'big-pro', 'coder-max'])
  })

  it('drops rate-limited and unavailable models', () => {
    const limited = [
      provider('a', ['x', 'y', 'z'], { unavailable_models: ['y'], limit: { scope: 'models', models: { z: 'soon' } } })
    ]

    expect(autoModelPool(limited, 'a', [], null).map(c => c.model)).toEqual(['x'])
  })
})

describe('applyAutoModelForTurn', () => {
  const seed = () => {
    queryClient.setQueryData(['model-options', 'default', 's1', null], { providers: catalog })
    $activeSessionId.set('s1')
    $currentModel.set('chat-mini')
    $currentProvider.set('a')
  }

  it('does nothing while Auto is off', async () => {
    seed()
    const request = vi.fn()

    expect(await applyAutoModelForTurn({ request, sessionId: 's1', text: 'refactor submit.ts' })).toBeNull()
    expect(request).not.toHaveBeenCalled()
  })

  it('switches the session (session-only) to the best model for the task', async () => {
    seed()
    setAutoModelEnabled(true)
    const request = vi.fn().mockResolvedValue({})

    const pick = await applyAutoModelForTurn({
      request,
      sessionId: 's1',
      text: 'refactor the submit function in submit.ts to drop the retry loop'
    })

    expect(pick).toEqual({ kind: 'coding', model: 'coder-max', provider: 'a' })
    expect(request).toHaveBeenCalledWith('config.set', {
      key: 'model',
      session_id: 's1',
      value: 'coder-max --provider a --session'
    })
    expect($currentModel.get()).toBe('coder-max')
    expect($autoModelPicks.get().s1?.kind).toBe('coding')
  })

  it('makes no write when the current model already wins', async () => {
    seed()
    setAutoModelEnabled(true)
    const request = vi.fn()

    expect((await applyAutoModelForTurn({ request, sessionId: 's1', text: 'hi' }))?.model).toBe('chat-mini')
    expect(request).not.toHaveBeenCalled()
  })

  it('never fails a send when the switch is refused', async () => {
    seed()
    setAutoModelEnabled(true)
    const request = vi.fn().mockRejectedValue(new Error('nope'))
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    expect(await applyAutoModelForTurn({ request, sessionId: 's1', text: 'refactor submit.ts now please' })).toBeNull()
    expect($currentModel.get()).toBe('chat-mini')
  })

  it('a manual pick turns Auto off', async () => {
    seed()
    setAutoModelEnabled(true)
    leaveAutoModel()
    const request = vi.fn()

    expect(await applyAutoModelForTurn({ request, sessionId: 's1', text: 'refactor submit.ts' })).toBeNull()
  })
})
