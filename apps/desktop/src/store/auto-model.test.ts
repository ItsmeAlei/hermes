// @vitest-environment jsdom
import type { ModelOptionProvider } from '@hermes/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ClientSessionState } from '@/app/types'
import { queryClient } from '@/lib/query-client'

import {
  $attackModeSessions,
  $autoModelDetails,
  $autoModelPicks,
  applyAutoModelForTurn,
  autoModelPool,
  isAttackModeActiveForTurn,
  leaveAutoModel,
  setAutoModelEnabled,
  setSessionAttackMode
} from './auto-model'
import { $favoriteModels } from './favorite-models'
import { $notifications, clearNotifications } from './notifications'
import { $activeSessionId, $currentModel, $currentProvider } from './session'
import { $sessionStates } from './session-states'
import { $unusedModels } from './unused-models'
import { $unusedProviders } from './unused-providers'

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
  $attackModeSessions.set({})
  $autoModelPicks.set({})
  $autoModelDetails.set({})
  $favoriteModels.set([])
  $unusedProviders.set([])
  $unusedModels.set([])
  $sessionStates.set({})
  $activeSessionId.set(null)
  $currentModel.set('')
  $currentProvider.set('')
  clearNotifications()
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

  it('strictly excludes UNUSED providers and UNUSED individual models including Favorites and -fast siblings', () => {
    const multi = [
      provider('a', ['coder-max', 'chat-mini']),
      provider('b', ['claude-sonnet', 'gemini-pro'])
    ]

    expect(
      autoModelPool(
        multi,
        'a',
        ['a::coder-max', 'b::claude-sonnet', 'a::chat-mini'],
        null,
        ['b'],
        ['a::coder-max-fast']
      ).map(c => `${c.provider}::${c.model}`)
    ).toEqual(['chat-mini'].map(m => `a::${m}`))
  })

  it('cascades across other healthy providers when current provider is unused or exhausted', () => {
    const multi = [
      provider('a', ['chat-mini'], { limit: { scope: 'account' } }),
      provider('b', ['claude-sonnet'])
    ]

    expect(autoModelPool(multi, 'a', [], null).map(c => `${c.provider}::${c.model}`)).toEqual(['b::claude-sonnet'])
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
      value: 'coder-max --provider a --session',
      confirm_expensive_model: true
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

  it('never picks a model placed in UNUSED even when starred in Favorites', async () => {
    seed()
    setAutoModelEnabled(true)
    $unusedModels.set(['a::coder-max'])
    const request = vi.fn().mockResolvedValue({})

    const pick = await applyAutoModelForTurn({
      request,
      sessionId: 's1',
      text: 'refactor submit.ts cleanly with unit tests'
    })

    expect(pick?.model).not.toBe('coder-max')
    expect(pick?.model).toBe('big-pro')
  })

  it('cascades to the next ranked candidate when top choice requires confirmation', async () => {
    seed()
    setAutoModelEnabled(true)
    const request = async <T>(_method: string, params?: Record<string, unknown>): Promise<T> =>
      (String(params?.value).startsWith('coder-max ') ? { confirm_required: true } : {}) as T

    const pick = await applyAutoModelForTurn({
      request,
      sessionId: 's1',
      text: 'refactor submit.ts cleanly with tests'
    })

    expect(pick).toEqual({ kind: 'coding', model: 'big-pro', provider: 'a' })
  })

  it('answers a first confirmation itself, without prompting', async () => {
    seed()
    setAutoModelEnabled(true)
    let asks = 0
    const request = async <T>(): Promise<T> => (asks++ === 0 ? { confirm_required: true } : {}) as T

    const pick = await applyAutoModelForTurn({ request, sessionId: 's1', text: 'refactor submit.ts cleanly with tests' })

    expect(pick?.model).toBe('coder-max')
    expect(asks).toBe(2)
  })
})

describe('Attack Mode OpenUncensored lock', () => {
  const mixedCatalog: ModelOptionProvider[] = [
    provider('anthropic', ['claude-opus-4-6', 'claude-haiku'], {
      capabilities: {
        'claude-opus-4-6': { fast: false, reasoning: true, context_window: 200_000 },
        'claude-haiku': { fast: true, reasoning: false }
      }
    }),
    provider('custom:openuncensored', ['kimi-k3.1-pro', 'gemma-4-12b-flash', 'deepseek-v4.1'], {
      name: 'OpenUncensored',
      capabilities: {
        'kimi-k3.1-pro': { fast: false, reasoning: true, context_window: 256_000 },
        'gemma-4-12b-flash': { fast: true, reasoning: false },
        'deepseek-v4.1': { fast: false, reasoning: true, context_window: 128_000 }
      }
    })
  ]

  const sessionSlice = (patch: Partial<ClientSessionState>): ClientSessionState =>
    ({
      storedSessionId: null,
      messages: [],
      branch: '',
      cwd: '',
      model: 'claude-opus-4-6',
      provider: 'anthropic',
      reasoningEffort: 'medium',
      serviceTier: '',
      fast: false,
      yolo: false,
      personality: '',
      busy: false,
      awaitingResponse: false,
      streamId: null,
      sawAssistantPayload: false,
      adoptedRunningTurn: false,
      pendingBranchGroup: null,
      interrupted: false,
      interimBoundaryPending: false,
      ...patch
    }) as ClientSessionState

  const seedMixed = (sessionId = 's1') => {
    queryClient.setQueryData(['model-options', 'default', sessionId, null], { providers: mixedCatalog })
    $activeSessionId.set(sessionId)
    $currentModel.set('claude-opus-4-6')
    $currentProvider.set('anthropic')
  }

  it('normal mode allows non-OpenUncensored providers while Attack Mode locks strictly to OpenUncensored', () => {
    const favorites = ['anthropic::claude-opus-4-6', 'anthropic::claude-haiku']

    expect(autoModelPool(mixedCatalog, 'anthropic', favorites, null).map(c => c.provider)).toEqual([
      'anthropic',
      'anthropic'
    ])

    const attackPool = autoModelPool(mixedCatalog, 'anthropic', favorites, null, [], [], [], { attackMode: true })

    expect(attackPool.map(c => c.provider)).toEqual([
      'custom:openuncensored',
      'custom:openuncensored',
      'custom:openuncensored'
    ])
  })

  it('switches immediately off a non-OpenUncensored model on Attack Mode trigger and stays locked across follow-ups', async () => {
    seedMixed('s1')
    setAutoModelEnabled(true)
    $favoriteModels.set(['anthropic::claude-opus-4-6', 'anthropic::claude-haiku'])
    const request = vi.fn().mockResolvedValue({})

    const first = await applyAutoModelForTurn({
      request,
      sessionId: 's1',
      text: 'Attack mode on target.example — audit subdomains and refactor scraper'
    })

    expect(first?.provider).toBe('custom:openuncensored')
    expect($attackModeSessions.get().s1).toBe(true)
    expect($autoModelDetails.get().s1?.attackMode).toBe(true)

    // Follow-up turn stays locked onto OpenUncensored until explicitly exited, while s2 remains normal.
    $sessionStates.set({
      s1: sessionSlice({
        model: first!.model,
        provider: first!.provider,
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Attack mode on target.example' }] }]
      }),
      s2: sessionSlice({ model: 'claude-opus-4-6', provider: 'anthropic' })
    })
    queryClient.setQueryData(['model-options', 'default', 's2', null], { providers: mixedCatalog })

    expect(isAttackModeActiveForTurn('s1', 'check passive dns records', $sessionStates.get().s1.messages)).toBe(true)
    expect(isAttackModeActiveForTurn('s2', 'refactor submit.ts', [])).toBe(false)

    const second = await applyAutoModelForTurn({
      request,
      sessionId: 's1',
      text: 'check passive dns records'
    })

    expect(second?.provider).toBe('custom:openuncensored')

    const exited = await applyAutoModelForTurn({
      request,
      sessionId: 's1',
      text: 'exit attack mode and refactor submit.ts'
    })

    expect($attackModeSessions.get().s1).toBeUndefined()
    expect(exited?.provider).toBe('anthropic')
  })

  it('excludes UNUSED OpenUncensored models in Attack Mode even when starred and warns when none remain', async () => {
    seedMixed('s1')
    setAutoModelEnabled(true)
    setSessionAttackMode('s1', true)
    $favoriteModels.set(['custom:openuncensored::kimi-k3.1-pro'])
    $unusedModels.set(['custom:openuncensored::kimi-k3.1-pro'])

    const poolAfterSingleUnused = autoModelPool(
      mixedCatalog,
      'anthropic',
      $favoriteModels.get(),
      null,
      [],
      $unusedModels.get(),
      [],
      { attackMode: true }
    )

    expect(poolAfterSingleUnused.map(c => c.model)).toEqual(['gemma-4-12b-flash', 'deepseek-v4.1'])

    // Put the entire OpenUncensored provider into UNUSED: must NEVER fall back to Anthropic.
    $unusedProviders.set(['custom:openuncensored'])
    const request = vi.fn().mockResolvedValue({})

    const blocked = await applyAutoModelForTurn({
      request,
      sessionId: 's1',
      text: 'go loud on shop.example'
    })

    expect(blocked).toBeNull()
    expect(request).not.toHaveBeenCalled()
    expect($notifications.get().some(n => n.id === 'auto-model-no-openuncensored')).toBe(true)
  })
})
