import { type ModelOptionProvider, type ModelOptionsResult, type ReasoningEffort } from '@hermes/shared'
import { atom } from 'nanostores'

import {
  AUTO_EFFORT,
  type AutoEffortSignals,
  clampEffortToSupported,
  classifyTaskDifficulty,
  conversationSignals,
  isAutoEffort
} from '@/lib/auto-effort'
import type { ChatMessage } from '@/lib/chat-messages'
import { findCatalogProvider, modelOptionsQueryKey } from '@/lib/model-options'
import { queryClient } from '@/lib/query-client'

import { applyAutoModelForTurn } from './auto-model'
import { $activeConnectionId } from './connections'
import { $modelPresets, type ModelPreset, modelPresetKey, setModelPreset } from './model-presets'
import { $activeGatewayProfile } from './profile'
import {
  $activeSessionId,
  $currentModel,
  $currentProvider,
  $currentReasoningEffort,
  $messages,
  setCurrentReasoningEffort
} from './session'
import { $sessionStates, sessionTileDelegate } from './session-states'

type RequestGateway = <T>(method: string, params?: Record<string, unknown>) => Promise<T>

/** The level Auto chose for each live session's latest message, keyed by runtime
 *  session id. Presentation only ("Auto (High)"); never persisted: the next send
 *  chooses again, so a lost entry only drops the hint. */
export const $autoEffortPicks = atom<Record<string, ReasoningEffort>>({})

export function recordAutoEffortPick(sessionId: string, level: ReasoningEffort): void {
  const current = $autoEffortPicks.get()

  if (current[sessionId] !== level) {
    $autoEffortPicks.set({ ...current, [sessionId]: level })
  }
}

/** The remembered preset that governs a route: the exact model id first, then its
 *  base id for a `-fast` sibling (the catalog keys a collapsed row by the base). */
function governingPreset(
  presets: Record<string, ModelPreset>,
  provider: string,
  model: string
): ModelPreset | undefined {
  if (!provider || !model) {
    return undefined
  }

  const exact = presets[modelPresetKey(provider, model)]

  if (exact?.effort !== undefined) {
    return exact
  }

  const base = model.replace(/-fast$/, '')

  return base === model ? exact : (presets[modelPresetKey(provider, base)] ?? exact)
}

/** True when the route's remembered effort is Auto. Pure over the presets map, so
 *  components can pass the value they subscribed to. `aliases` are other names of
 *  the same provider (the catalog row's slug for a session that reports an alias):
 *  the first name whose preset remembers an effort decides. */
export function isAutoEffortRoute(
  presets: Record<string, ModelPreset>,
  provider: string,
  model: string,
  aliases: readonly string[] = []
): boolean {
  for (const name of [provider, ...aliases]) {
    const preset = governingPreset(presets, name, model)

    if (preset?.effort !== undefined) {
      return isAutoEffort(preset.effort)
    }
  }

  return false
}

/** The route and transcript a runtime session sends with: its tile/cache slice,
 *  else the primary composer's stores when it is the active session. */
function sessionRoute(sessionId: null | string): { messages: readonly ChatMessage[]; model: string; provider: string } {
  const slice = sessionId ? $sessionStates.get()[sessionId] : undefined
  const primary = !sessionId || sessionId === $activeSessionId.get()

  return {
    model: slice?.model || (primary ? $currentModel.get() : ''),
    provider: slice?.provider || (primary ? $currentProvider.get() : ''),
    messages: slice?.messages?.length ? slice.messages : primary ? $messages.get() : []
  }
}

/** The provider's row in the catalog cached for THIS session (whatever profile
 *  or connection owns it), else in the active owner's session or global catalog.
 *  undefined when no cached catalog lists the provider. */
function sessionCatalogProvider(sessionId: string, provider: string): ModelOptionProvider | undefined {
  const sessionCatalogs = queryClient
    .getQueriesData<ModelOptionsResult>({ queryKey: ['model-options'] })
    .filter(([key]) => key[2] === sessionId)
    .map(([, data]) => data)

  const owner = { connection: $activeConnectionId.get() || null, profile: $activeGatewayProfile.get() }

  const ownerCatalogs = [
    modelOptionsQueryKey(owner.profile, sessionId, owner.connection),
    modelOptionsQueryKey(owner.profile, null, owner.connection)
  ].map(key => queryClient.getQueryData<ModelOptionsResult>(key))

  for (const data of [...sessionCatalogs, ...ownerCatalogs]) {
    const row = findCatalogProvider(data?.providers ?? [], provider)

    if (row) {
      return row
    }
  }

  return undefined
}

/** The session's current effort as this window knows it, '' when unknown. */
function knownSessionEffort(sessionId: string): string {
  const slice = $sessionStates.get()[sessionId]

  if (slice) {
    return slice.reasoningEffortPending ? '' : slice.reasoningEffort
  }

  return sessionId === $activeSessionId.get() ? $currentReasoningEffort.get() : ''
}

export interface AutoEffortTurn {
  request: RequestGateway
  /** The live runtime session the message is about to be submitted to. */
  sessionId: string
  /** What the user typed (without attachment refs). */
  text: string
  images?: number
  files?: number
}

/**
 * Before a send: when the session's model is on Auto, judge the message, clamp the
 * level to what the model declares, and put it on the session (`config.set
 * key=reasoning`, the menu's own write) so this turn runs at it. Returns the
 * level, or null when Auto is off or does not apply.
 *
 * Never blocks or fails a send: no write is made when the session already runs at
 * the level, and a failed write leaves the session's previous level in place.
 */
export async function applyAutoEffortForTurn(turn: AutoEffortTurn): Promise<null | ReasoningEffort> {
  const { request, sessionId } = turn

  if (!sessionId) {
    return null
  }

  // Auto model goes first: the level below is judged for (and clamped to) the
  // model this turn will actually run on.
  await applyAutoModelForTurn(turn)

  const { messages, model, provider } = sessionRoute(sessionId)
  const catalogRow = provider && model ? sessionCatalogProvider(sessionId, provider) : undefined
  const aliases = catalogRow && catalogRow.slug !== provider ? [catalogRow.slug] : []

  if (!isAutoEffortRoute($modelPresets.get(), provider, model, aliases)) {
    return null
  }

  const caps = catalogRow?.capabilities?.[model] ?? catalogRow?.capabilities?.[model.replace(/-fast$/, '')]

  // A model without a reasoning control has nothing for Auto to set.
  if (caps?.reasoning === false) {
    return null
  }

  const signals: AutoEffortSignals = {
    text: turn.text,
    images: turn.images,
    files: turn.files,
    previousPick: $autoEffortPicks.get()[sessionId] ?? null,
    ...conversationSignals(messages)
  }

  const level = clampEffortToSupported(classifyTaskDifficulty(signals).level, caps?.reasoning_efforts)

  if (knownSessionEffort(sessionId) !== level) {
    try {
      await request('config.set', { key: 'reasoning', session_id: sessionId, value: level })
    } catch (error) {
      console.warn('[auto-effort] could not set the level for this turn', error)

      return null
    }

    if (sessionId === $activeSessionId.get()) {
      setCurrentReasoningEffort(level)
    }

    if ($sessionStates.get()[sessionId]) {
      sessionTileDelegate()?.updateSession(sessionId, state => ({
        ...state,
        reasoningEffort: level,
        reasoningEffortWire: ''
      }))
    }
  }

  recordAutoEffortPick(sessionId, level)

  return level
}

/** A level set by hand (keyboard step, `/reasoning <level>`) ends Auto for the
 *  session's model, as a menu pick does: otherwise the next send would replace
 *  it. `sessionId` null means the primary composer (a draft). */
export function leaveAutoEffort(sessionId: null | string, level: string): void {
  const { model, provider } = sessionRoute(sessionId)

  if (isAutoEffortRoute($modelPresets.get(), provider, model)) {
    setModelPreset(provider, model, { effort: level })
  }
}

/** `/reasoning auto`: Auto for the session's model. False when the session has
 *  no known model to remember it for. */
export function enterAutoEffort(sessionId: null | string): boolean {
  const { model, provider } = sessionRoute(sessionId)

  if (!provider || !model) {
    return false
  }

  setModelPreset(provider, model, { effort: AUTO_EFFORT })

  return true
}
