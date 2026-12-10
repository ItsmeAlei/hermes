import type { ModelOptionsResult } from '@hermes/shared'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ClientSessionState } from '@/app/types'
import { modelOptionsQueryKey } from '@/lib/model-options'
import { queryClient } from '@/lib/query-client'

import {
  $autoEffortPicks,
  applyAutoEffortForTurn,
  autoEffortShownLevel,
  enterAutoEffort,
  isAutoEffortRoute,
  isSyncedAutoEffortRoute,
  leaveAutoEffort,
  recordAutoEffortPick
} from './auto-effort'
import {
  $attackModeSessions,
  $autoModelDetails,
  $autoModelPicks,
  setAutoModelEnabled,
  setSessionAttackMode
} from './auto-model'
import { $modelPresets, applyModelPreset, getModelPreset, setModelPreset } from './model-presets'
import { $activeGatewayProfile } from './profile'
import {
  $currentReasoningEffort,
  setActiveSessionId,
  setCurrentModel,
  setCurrentProvider,
  setCurrentReasoningEffort
} from './session'
import { $sessionStates, type SessionTileDelegate, setSessionTileDelegate } from './session-states'
import { $unusedProviders } from './unused-providers'

type Call = { method: string; params?: Record<string, unknown> }

function recorder(fail = false) {
  const calls: Call[] = []

  const request = async <T>(method: string, params?: Record<string, unknown>): Promise<T> => {
    calls.push({ method, params })

    if (fail) {
      throw new Error('gateway down')
    }

    return { value: params?.value } as T
  }

  return { calls, request }
}

function slice(patch: Partial<ClientSessionState>): ClientSessionState {
  return {
    storedSessionId: null,
    messages: [],
    branch: '',
    cwd: '',
    model: '',
    provider: '',
    reasoningEffort: '',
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
  } as ClientSessionState
}

function catalog(
  provider: string,
  model: string,
  caps: Record<string, unknown>,
  aliases?: string[]
): ModelOptionsResult {
  return {
    providers: [{ slug: provider, name: provider, aliases, models: [model], capabilities: { [model]: caps } }]
  } as unknown as ModelOptionsResult
}

const HARD = 'Refactor the reconnect loop and find the root cause of the race condition in src/api/client.ts'

beforeEach(() => {
  $modelPresets.set({})
  $autoEffortPicks.set({})
  $sessionStates.set({})
  queryClient.clear()
  setActiveSessionId('primary')
  setCurrentProvider('anthropic')
  setCurrentModel('claude-x')
  setCurrentReasoningEffort('medium')
})

afterEach(() => {
  setAutoModelEnabled(false)
  $attackModeSessions.set({})
  $autoEffortPicks.set({})
  $autoModelPicks.set({})
  $autoModelDetails.set({})
  $unusedProviders.set([])
  setSessionTileDelegate(null as unknown as SessionTileDelegate)
  vi.restoreAllMocks()
})

describe('isAutoEffortRoute', () => {
  it('is off without a preset or with a fixed level', () => {
    expect(isAutoEffortRoute({}, 'anthropic', 'claude-x')).toBe(false)
    expect(isAutoEffortRoute({ 'anthropic::claude-x': { effort: 'high' } }, 'anthropic', 'claude-x')).toBe(false)
    expect(isAutoEffortRoute({ 'anthropic::claude-x': { fast: true } }, 'anthropic', 'claude-x')).toBe(false)
  })

  it('is on when the model remembers Auto', () => {
    expect(isAutoEffortRoute({ 'anthropic::claude-x': { effort: 'auto' } }, 'anthropic', 'claude-x')).toBe(true)
  })

  it('needs both a provider and a model', () => {
    expect(isAutoEffortRoute({ '::claude-x': { effort: 'auto' } }, '', 'claude-x')).toBe(false)
  })

  it('reads a -fast sibling through its base model', () => {
    const presets = { 'openai::gpt-x': { effort: 'auto' } }

    expect(isAutoEffortRoute(presets, 'openai', 'gpt-x-fast')).toBe(true)
    expect(isAutoEffortRoute({ ...presets, 'openai::gpt-x-fast': { effort: 'low' } }, 'openai', 'gpt-x-fast')).toBe(
      false
    )
  })

  it('checks provider aliases after the reported provider', () => {
    const presets = { 'local::m': { effort: 'auto' } }

    expect(isAutoEffortRoute(presets, 'custom:local', 'm')).toBe(false)
    expect(isAutoEffortRoute(presets, 'custom:local', 'm', ['local'])).toBe(true)
    expect(
      isAutoEffortRoute({ ...presets, 'custom:local::m': { effort: 'high' } }, 'custom:local', 'm', ['local'])
    ).toBe(false)
  })
})

describe('autoEffortShownLevel', () => {
  it("prefers this chat's latest pick", () => {
    expect(autoEffortShownLevel('xhigh', 'low')).toBe('xhigh')
    expect(autoEffortShownLevel('xhigh', '', true)).toBe('xhigh')
  })

  it("falls back to the session's reported level", () => {
    expect(autoEffortShownLevel(undefined, 'High ')).toBe('high')
  })

  it('shows nothing while the level is unknown or not a level', () => {
    expect(autoEffortShownLevel(undefined, 'high', true)).toBeUndefined()
    expect(autoEffortShownLevel(undefined, '')).toBeUndefined()
    expect(autoEffortShownLevel(undefined, 'none')).toBeUndefined()
    expect(autoEffortShownLevel(undefined, 'auto')).toBeUndefined()
  })
})

describe('applyAutoEffortForTurn', () => {
  it('does nothing when the model is not on Auto', async () => {
    const { calls, request } = recorder()
    setModelPreset('anthropic', 'claude-x', { effort: 'high' })

    await expect(applyAutoEffortForTurn({ request, sessionId: 'primary', text: HARD })).resolves.toBeNull()
    expect(calls).toEqual([])
    expect($autoEffortPicks.get()).toEqual({})
  })

  it('does nothing without a session', async () => {
    const { calls, request } = recorder()
    setModelPreset('anthropic', 'claude-x', { effort: 'auto' })

    await expect(applyAutoEffortForTurn({ request, sessionId: '', text: HARD })).resolves.toBeNull()
    expect(calls).toEqual([])
  })

  it('sets the picked level on the session before the send and remembers it', async () => {
    const { calls, request } = recorder()
    setModelPreset('anthropic', 'claude-x', { effort: 'auto' })

    const picked = await applyAutoEffortForTurn({ request, sessionId: 'primary', text: HARD })

    expect(picked).not.toBeNull()
    expect(['high', 'xhigh', 'max', 'ultra']).toContain(picked)
    expect(calls).toEqual([
      { method: 'config.set', params: { key: 'reasoning', session_id: 'primary', value: picked } }
    ])
    expect($currentReasoningEffort.get()).toBe(picked)
    expect($autoEffortPicks.get()).toEqual({ primary: picked })
    // The preset keeps Auto: the level is this turn's, not a new pick.
    expect(getModelPreset('anthropic', 'claude-x').effort).toBe('auto')
  })

  it('picks a low level for small talk', async () => {
    const { calls, request } = recorder()
    setModelPreset('anthropic', 'claude-x', { effort: 'auto' })

    await expect(applyAutoEffortForTurn({ request, sessionId: 'primary', text: 'thanks!' })).resolves.toBe('minimal')
    expect(calls[0]?.params?.value).toBe('minimal')
  })

  it('skips the write when the session already runs at the level', async () => {
    const { calls, request } = recorder()
    setModelPreset('anthropic', 'claude-x', { effort: 'auto' })
    setCurrentReasoningEffort('minimal')

    await expect(applyAutoEffortForTurn({ request, sessionId: 'primary', text: 'hi' })).resolves.toBe('minimal')
    expect(calls).toEqual([])
    expect($autoEffortPicks.get()).toEqual({ primary: 'minimal' })
  })

  it('clamps to the levels the model declares', async () => {
    const { calls, request } = recorder()
    setModelPreset('anthropic', 'claude-x', { effort: 'auto' })
    setCurrentReasoningEffort('low')
    $activeGatewayProfile.set('default')
    queryClient.setQueryData(
      modelOptionsQueryKey('default', 'primary'),
      catalog('anthropic', 'claude-x', { reasoning: true, reasoning_efforts: ['low', 'medium'] })
    )

    await expect(applyAutoEffortForTurn({ request, sessionId: 'primary', text: HARD })).resolves.toBe('medium')
    expect(calls[0]?.params?.value).toBe('medium')
  })

  it('finds a tile session catalog under any profile', async () => {
    const { calls, request } = recorder()
    const updateSession = vi.fn()
    setSessionTileDelegate({ updateSession } as unknown as SessionTileDelegate)
    $sessionStates.set({ tile: slice({ model: 'gpt-x', provider: 'openai', reasoningEffort: 'medium' }) })
    setModelPreset('openai', 'gpt-x', { effort: 'auto' })
    queryClient.setQueryData(
      modelOptionsQueryKey('work', 'tile', 'conn-2'),
      catalog('openai', 'gpt-x', { reasoning: true, reasoning_efforts: ['minimal', 'high'] })
    )

    await expect(applyAutoEffortForTurn({ request, sessionId: 'tile', text: HARD })).resolves.toBe('high')
    expect(calls).toEqual([{ method: 'config.set', params: { key: 'reasoning', session_id: 'tile', value: 'high' } }])
    // A tile's pick paints its own slice, never the primary composer.
    expect($currentReasoningEffort.get()).toBe('medium')
    expect(updateSession).toHaveBeenCalledWith('tile', expect.any(Function))

    const update = updateSession.mock.calls[0][1] as (state: ClientSessionState) => ClientSessionState

    expect(update(slice({ reasoningEffort: 'medium', reasoningEffortWire: 'medium' }))).toMatchObject({
      reasoningEffort: 'high',
      reasoningEffortWire: ''
    })
  })

  it('skips a tile write only when its slice reports the level (not while pending)', async () => {
    const { calls, request } = recorder()
    setSessionTileDelegate({ updateSession: vi.fn() } as unknown as SessionTileDelegate)
    setModelPreset('openai', 'gpt-x', { effort: 'auto' })

    $sessionStates.set({ tile: slice({ model: 'gpt-x', provider: 'openai', reasoningEffort: 'minimal' }) })
    await applyAutoEffortForTurn({ request, sessionId: 'tile', text: 'hi' })
    expect(calls).toEqual([])

    $sessionStates.set({
      tile: slice({ model: 'gpt-x', provider: 'openai', reasoningEffort: 'minimal', reasoningEffortPending: true })
    })
    await applyAutoEffortForTurn({ request, sessionId: 'tile', text: 'hi' })
    expect(calls).toHaveLength(1)
  })

  it('reads Auto written from the catalog row under its slug', async () => {
    const { calls, request } = recorder()
    setCurrentProvider('custom:local')
    setCurrentModel('qwen')
    setModelPreset('local', 'qwen', { effort: 'auto' })
    $activeGatewayProfile.set('default')
    queryClient.setQueryData(
      modelOptionsQueryKey('default', null),
      catalog('local', 'qwen', { reasoning: true }, ['custom:local'])
    )

    await expect(applyAutoEffortForTurn({ request, sessionId: 'primary', text: HARD })).resolves.not.toBeNull()
    expect(calls).toHaveLength(1)
  })

  it('leaves a model without a reasoning control alone', async () => {
    const { calls, request } = recorder()
    setModelPreset('anthropic', 'claude-x', { effort: 'auto' })
    $activeGatewayProfile.set('default')
    queryClient.setQueryData(
      modelOptionsQueryKey('default', 'primary'),
      catalog('anthropic', 'claude-x', { reasoning: false })
    )

    await expect(applyAutoEffortForTurn({ request, sessionId: 'primary', text: HARD })).resolves.toBeNull()
    expect(calls).toEqual([])
  })

  it('never fails the send when the write fails', async () => {
    const { calls, request } = recorder(true)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    setModelPreset('anthropic', 'claude-x', { effort: 'auto' })

    await expect(applyAutoEffortForTurn({ request, sessionId: 'primary', text: HARD })).resolves.toBeNull()
    expect(calls).toHaveLength(1)
    // The session's own level stays; no pick is shown for a level that never landed.
    expect($currentReasoningEffort.get()).toBe('medium')
    expect($autoEffortPicks.get()).toEqual({})
  })

  it('keeps the previous level for a bare go-ahead', async () => {
    const { request } = recorder()
    setModelPreset('anthropic', 'claude-x', { effort: 'auto' })
    recordAutoEffortPick('primary', 'xhigh')

    await expect(applyAutoEffortForTurn({ request, sessionId: 'primary', text: 'continue' })).resolves.toBe('xhigh')
  })

  it('uses the conversation: a tool-heavy run raises the level', async () => {
    const { request } = recorder()
    setModelPreset('openai', 'gpt-x', { effort: 'auto' })
    setSessionTileDelegate({ updateSession: vi.fn() } as unknown as SessionTileDelegate)

    const tools = Array.from({ length: 15 }, (_, i) => ({
      type: 'tool-call' as const,
      toolCallId: `t${i}`,
      toolName: 'terminal',
      args: {},
      argsText: '{}'
    }))

    const text = 'now do the same for the other two panels'

    $sessionStates.set({ quiet: slice({ model: 'gpt-x', provider: 'openai' }) })
    const quiet = await applyAutoEffortForTurn({ request, sessionId: 'quiet', text })

    $sessionStates.set({
      busy: slice({ model: 'gpt-x', provider: 'openai', messages: [{ id: 'a', role: 'assistant', parts: tools }] })
    })
    const busy = await applyAutoEffortForTurn({ request, sessionId: 'busy', text })

    expect(quiet).toBe('low')
    expect(busy).toBe('medium')
  })
})

describe('applyModelPreset with Auto', () => {
  it('never sends auto to the gateway and keeps the session level', async () => {
    const { calls, request } = recorder()
    setCurrentReasoningEffort('high')

    await applyModelPreset({ effort: 'auto', serviceTier: 'normal' }, { failMessage: 'x', request, sessionId: 's1' })

    expect(calls.some(call => call.params?.key === 'reasoning')).toBe(false)
    expect($currentReasoningEffort.get()).toBe('high')
  })
})

describe('leaving and entering Auto', () => {
  it('a level set by hand replaces Auto in the preset', () => {
    setModelPreset('anthropic', 'claude-x', { effort: 'auto' })

    leaveAutoEffort('primary', 'low')

    expect(getModelPreset('anthropic', 'claude-x').effort).toBe('low')
  })

  it('a draft (no session) uses the primary composer route', () => {
    setModelPreset('anthropic', 'claude-x', { effort: 'auto' })

    leaveAutoEffort(null, 'none')

    expect(getModelPreset('anthropic', 'claude-x').effort).toBe('none')
  })

  it('does not touch a preset that is not on Auto', () => {
    setModelPreset('anthropic', 'claude-x', { effort: 'high', fast: true })

    leaveAutoEffort('primary', 'low')

    expect(getModelPreset('anthropic', 'claude-x')).toMatchObject({ effort: 'high', fast: true })
  })

  it('/reasoning auto turns Auto on for the session model', () => {
    expect(enterAutoEffort('primary')).toBe(true)
    expect(getModelPreset('anthropic', 'claude-x').effort).toBe('auto')
  })

  it('/reasoning auto needs a model', () => {
    setCurrentModel('')

    expect(enterAutoEffort('primary')).toBe(false)
    expect($modelPresets.get()).toEqual({})
  })
})

describe('synchronized Auto-Model and Auto-Effort', () => {
  it('syncs effort across Auto-Model switches unless a fixed effort override was saved', async () => {
    const { calls, request } = recorder()

    setAutoModelEnabled(true)
    $activeGatewayProfile.set('default')
    setCurrentProvider('anthropic')
    setCurrentModel('claude-haiku')
    setCurrentReasoningEffort('high')
    queryClient.setQueryData(modelOptionsQueryKey('default', 'primary'), {
      providers: [
        {
          authenticated: true,
          models: ['claude-haiku', 'claude-coder-opus'],
          name: 'Anthropic',
          slug: 'anthropic',
          capabilities: {
            'claude-coder-opus': { fast: false, reasoning: true, reasoning_efforts: ['low', 'medium', 'high', 'max'] },
            'claude-haiku': { fast: true, reasoning: true, reasoning_efforts: ['minimal', 'low', 'medium'] }
          }
        }
      ]
    })

    expect(isSyncedAutoEffortRoute({}, 'anthropic', 'claude-coder-opus', [], true)).toBe(true)
    expect(
      isSyncedAutoEffortRoute({ 'anthropic::claude-coder-opus': { effort: 'low' } }, 'anthropic', 'claude-coder-opus', [], true)
    ).toBe(false)

    // Even though currentReasoningEffort started at 'high', switching models writes 'config.set:reasoning' unconditionally!
    const effort = await applyAutoEffortForTurn({ request, sessionId: 'primary', text: HARD })

    expect(['high', 'xhigh', 'max']).toContain(effort)
    expect(calls.some(call => call.method === 'config.set' && call.params?.key === 'model')).toBe(true)
    expect(calls.some(call => call.method === 'config.set' && call.params?.key === 'reasoning')).toBe(true)
    expect($autoModelDetails.get().primary?.effort).toBe(effort)
  })

  it('locks onto OpenUncensored during Attack Mode and clears stale effort on non-reasoning switch', async () => {
    const { calls, request } = recorder()

    setAutoModelEnabled(true)
    $activeGatewayProfile.set('default')
    setCurrentProvider('anthropic')
    setCurrentModel('claude-x')
    setCurrentReasoningEffort('medium')
    $autoEffortPicks.set({ primary: 'high' })
    $autoModelDetails.set({
      primary: {
        kind: 'coding',
        model: 'claude-x',
        provider: 'anthropic',
        complexity: 'heavy',
        effort: 'high',
        reasons: ['code-block']
      }
    })

    queryClient.setQueryData(modelOptionsQueryKey('default', 'primary'), {
      providers: [
        {
          authenticated: true,
          models: ['claude-x'],
          name: 'Anthropic',
          slug: 'anthropic',
          capabilities: { 'claude-x': { fast: false, reasoning: true, reasoning_efforts: ['low', 'medium', 'high'] } }
        },
        {
          authenticated: true,
          models: ['gemma-4-12b-flash', 'kimi-k3.1-pro'],
          name: 'OpenUncensored',
          slug: 'openuncensored',
          capabilities: {
            'gemma-4-12b-flash': { fast: true, reasoning: false },
            'kimi-k3.1-pro': { fast: false, reasoning: true, reasoning_efforts: ['low', 'medium', 'high', 'max'] }
          }
        }
      ]
    })

    // Heavy Attack Mode prompt switches to kimi-k3.1-pro and sets high+ effort.
    const attackEffort = await applyAutoEffortForTurn({
      request,
      sessionId: 'primary',
      text: `Attack mode on target.io — ${HARD}`
    })

    expect(['high', 'max']).toContain(attackEffort)
    expect(calls.some(c => c.params?.key === 'model' && String(c.params?.value).includes('--provider openuncensored'))).toBe(
      true
    )
    expect($autoModelDetails.get().primary?.attackMode).toBe(true)

    // Tiny chat turn inside Attack Mode -> switches to gemma-4-12b-flash (non-reasoning) and clears stale effort.
    const noReasoningEffort = await applyAutoEffortForTurn({ request, sessionId: 'primary', text: 'thanks!' })

    expect(noReasoningEffort).toBeNull()
    expect($autoEffortPicks.get().primary).toBeUndefined()
    expect($autoModelDetails.get().primary?.effort).toBeUndefined()

    // Empty OpenUncensored pool during Attack Mode must not mutate effort on a non-OpenUncensored session.
    setSessionAttackMode('s-blocked', true)
    setActiveSessionId('s-blocked')
    setCurrentProvider('anthropic')
    setCurrentModel('claude-x')
    $unusedProviders.set(['openuncensored'])
    queryClient.setQueryData(modelOptionsQueryKey('default', 's-blocked'), {
      providers: [
        {
          authenticated: true,
          models: ['claude-x'],
          name: 'Anthropic',
          slug: 'anthropic',
          capabilities: { 'claude-x': { fast: false, reasoning: true } }
        }
      ]
    })
    const callsBefore = calls.length
    const blockedEffort = await applyAutoEffortForTurn({ request, sessionId: 's-blocked', text: HARD })

    expect(blockedEffort).toBeNull()
    expect(calls.length).toBe(callsBefore)
  })

  it('guards concurrent turns with epoch checks so superseded effort resolution does not win', async () => {
    setAutoModelEnabled(true)
    $activeGatewayProfile.set('default')
    setCurrentProvider('anthropic')
    setCurrentModel('claude-x')
    setCurrentReasoningEffort('medium')
    queryClient.setQueryData(modelOptionsQueryKey('default', 'primary'), {
      providers: [
        {
          authenticated: true,
          models: ['claude-x', 'claude-coder-opus'],
          name: 'Anthropic',
          slug: 'anthropic',
          capabilities: {
            'claude-x': { fast: false, reasoning: true, reasoning_efforts: ['low', 'medium', 'high'] },
            'claude-coder-opus': { fast: false, reasoning: true, reasoning_efforts: ['low', 'medium', 'high'] }
          }
        }
      ]
    })

    let resolveFirst!: () => void
    let callCount = 0
    const request = async <T>(_method: string, _params?: Record<string, unknown>): Promise<T> => {
      callCount += 1

      if (callCount === 1) {
        await new Promise<void>(resolve => {
          resolveFirst = resolve
        })
      }

      return {} as T
    }

    const first = applyAutoEffortForTurn({ request, sessionId: 'primary', text: HARD })
    const second = await applyAutoEffortForTurn({ request, sessionId: 'primary', text: 'thanks!' })

    resolveFirst()

    expect(await first).toBeNull()
    expect(second).toBe('low')
  })
})
