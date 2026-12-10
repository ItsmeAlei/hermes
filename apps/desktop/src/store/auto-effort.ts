import {
  isReasoningEffort,
  type ModelOptionProvider,
  type ModelOptionsResult,
  type ReasoningEffort
} from '@hermes/shared'
import { atom } from 'nanostores'

import {
  AUTO_EFFORT,
  type AutoEffortSignals,
  clampEffortToSupported,
  classifyTaskDifficulty,
  conversationSignals,
  isAutoEffort
} from '@/lib/auto-effort'
import { isOpenUncensoredProvider, syncAutoEffortWithTask } from '@/lib/auto-model'
import type { ChatMessage } from '@/lib/chat-messages'
import { findCatalogProvider, modelOptionsQueryKey } from '@/lib/model-options'
import { queryClient } from '@/lib/query-client'

import {
  $autoModelEnabled,
  applyAutoModelForTurnDetailed,
  clearAutoModelPickEffort,
  isAttackModeActiveForTurn,
  setAutoModelPickEffort
} from './auto-model'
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

const effortEpochBySession = new Map<string, number>()

function nextEffortEpoch(sessionId: string): number {
  const next = (effortEpochBySession.get(sessionId) ?? 0) + 1

  effortEpochBySession.set(sessionId, next)

  return next
}

/** The level to show beside Auto: what it picked for this chat's latest message,
 *  else the level the session runs at now (what Auto last set, or starts from).
 *  undefined while the session has not reported its level. */
export function autoEffortShownLevel(
  pick: ReasoningEffort | undefined,
  sessionEffort: string,
  pending = false
): ReasoningEffort | undefined {
  if (pick) {
    return pick
  }

  const value = sessionEffort.trim().toLowerCase()

  return !pending && isReasoningEffort(value) ? value : undefined
}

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

/** True when Auto effort should govern this turn: either the route's preset is
 *  explicitly Auto, OR Auto-Model is active and no explicit fixed effort override
 *  was saved for the picked model (so Auto-Effort stays in sync across model switches). */
export function isSyncedAutoEffortRoute(
  presets: Record<string, ModelPreset>,
  provider: string,
  model: string,
  aliases: readonly string[] = [],
  autoModelEnabled = false
): boolean {
  if (!provider || !model) {
    return false
  }

  for (const name of [provider, ...aliases]) {
    const preset = governingPreset(presets, name, model)

    if (preset?.effort !== undefined) {
      return isAutoEffort(preset.effort)
    }
  }

  return autoModelEnabled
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
 * Before a send: runs Auto-Model first (if enabled), then resolves synchronized
 * Auto-Effort clamped to the active/picked model's capabilities and applies it
 * on the session (`config.set key=reasoning`).
 *
 * When Auto-Model switches models, effort is written unconditionally so the newly
 * switched model does not keep stale defaults or stale local effort state.
 */
export async function applyAutoEffortForTurn(turn: AutoEffortTurn): Promise<null | ReasoningEffort> {
  const { request, sessionId } = turn

  if (!sessionId) {
    return null
  }

  const epoch = nextEffortEpoch(sessionId)

  // Auto model goes first: effort below is synchronized with its task decision
  // and clamped to the model this turn will actually run on.
  const autoModelResult = await applyAutoModelForTurnDetailed(turn)

  if (effortEpochBySession.get(sessionId) !== epoch) {
    return null
  }

  const { messages, model, provider } = sessionRoute(sessionId)
  const catalogRow = provider && model ? sessionCatalogProvider(sessionId, provider) : undefined
  const aliases = catalogRow && catalogRow.slug !== provider ? [catalogRow.slug] : []
  const explicitAutoEffort = isAutoEffortRoute($modelPresets.get(), provider, model, aliases)

  if (
    $autoModelEnabled.get() &&
    !autoModelResult &&
    isAttackModeActiveForTurn(sessionId, turn.text, messages) &&
    !isOpenUncensoredProvider(provider) &&
    !explicitAutoEffort
  ) {
    return null
  }

  const syncedEnabled = isSyncedAutoEffortRoute(
    $modelPresets.get(),
    provider,
    model,
    aliases,
    $autoModelEnabled.get()
  )

  if (!syncedEnabled) {
    return null
  }

  const caps =
    autoModelResult?.candidate.capabilities ??
    catalogRow?.capabilities?.[model] ??
    catalogRow?.capabilities?.[model.replace(/-fast$/, '')]

  // A model without a reasoning control has nothing for Auto to set; clear stale effort telemetry.
  if (caps?.reasoning === false) {
    const picks = $autoEffortPicks.get()

    if (sessionId in picks) {
      const next = { ...picks }
      delete next[sessionId]
      $autoEffortPicks.set(next)
    }

    clearAutoModelPickEffort(sessionId)

    return null
  }

  const signals: AutoEffortSignals = {
    text: turn.text,
    images: turn.images,
    files: turn.files,
    previousPick: $autoEffortPicks.get()[sessionId] ?? null,
    ...conversationSignals(messages)
  }

  const rawDifficulty = classifyTaskDifficulty(signals)
  const syncedDecision = autoModelResult?.task
    ? syncAutoEffortWithTask(rawDifficulty, autoModelResult.task)
    : rawDifficulty
  const level = clampEffortToSupported(syncedDecision.level, caps?.reasoning_efforts)

  // Always write reasoning when Auto-Model switched models on this turn (model switches reset reasoning on the gateway).
  if (autoModelResult?.switched || knownSessionEffort(sessionId) !== level) {
    try {
      await request('config.set', { key: 'reasoning', session_id: sessionId, value: level })
    } catch (error) {
      console.warn('[auto-effort] could not set the level for this turn', error)

      return null
    }

    if (effortEpochBySession.get(sessionId) !== epoch) {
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

  if (autoModelResult) {
    setAutoModelPickEffort(sessionId, level)
  }

  return level
}

/** A level set by hand (keyboard step, `/reasoning <level>`) ends Auto for the
 *  session's model, as a menu pick does: otherwise the next send would replace
 *  it. `sessionId` null means the primary composer (a draft). */
export function leaveAutoEffort(sessionId: null | string, level: string): void {
  const { model, provider } = sessionRoute(sessionId)

  if (isSyncedAutoEffortRoute($modelPresets.get(), provider, model, [], $autoModelEnabled.get())) {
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
