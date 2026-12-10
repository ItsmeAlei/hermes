import { type ModelOptionProvider, type ModelOptionsResult, planBlocks, type ReasoningEffort } from '@hermes/shared'
import { atom } from 'nanostores'

import { conversationSignals } from '@/lib/auto-effort'
import {
  type AutoModelCandidate,
  type AutoTaskComplexity,
  type AutoTaskDecision,
  type AutoTaskKind,
  classifyTaskKind,
  conversationContextSignals,
  detectAttackModeFromHistory,
  estimateTurnTokens,
  isAttackModeExit,
  isAttackModeTrigger,
  isOpenUncensoredProvider,
  rankModelsForTask
} from '@/lib/auto-model'
import type { ChatMessage } from '@/lib/chat-messages'
import { catalogProviderMatches, modelOptionsQueryKey } from '@/lib/model-options'
import { queryClient } from '@/lib/query-client'
import { persistBoolean, storedBoolean } from '@/lib/storage'

import { $activeConnectionId } from './connections'
import { $favoriteModels, favoriteModelKey } from './favorite-models'
import { $visibleModels, effectiveVisibleKeys, modelVisibilityKey } from './model-visibility'
import { notify } from './notifications'
import { $activeGatewayProfile } from './profile'
import { $providerOrder, applyProviderOrder } from './provider-order'
import {
  $activeSessionId,
  $currentModel,
  $currentProvider,
  $messages,
  setCurrentModelTransient,
  setCurrentProviderTransient
} from './session'
import { $sessionStates, sessionTileDelegate } from './session-states'
import { $unusedModels, isModelOrProviderUnused } from './unused-models'
import { $unusedProviders } from './unused-providers'

type RequestGateway = <T>(method: string, params?: Record<string, unknown>) => Promise<T>

const STORAGE_KEY = 'hermes.desktop.auto-model'

/**
 * Auto model: one desktop-wide switch (the "Auto" row at the top of the model
 * picker). While on, each send picks a model from the person's own configured
 * (and non-UNUSED) models by task kind & complexity (`lib/auto-model.ts`) and
 * puts it on the session first as a session-only switch: Auto never rewrites the
 * profile default. A model picked by hand turns it off (`leaveAutoModel`).
 */
export const $autoModelEnabled = atom<boolean>(storedBoolean(STORAGE_KEY, false))

export function setAutoModelEnabled(on: boolean): void {
  if ($autoModelEnabled.get() !== on) {
    $autoModelEnabled.set(on)
    persistBoolean(STORAGE_KEY, on)
  }
}

/** A manual model pick ends Auto: otherwise the next send would replace it. */
export function leaveAutoModel(): void {
  setAutoModelEnabled(false)
}

export interface AutoModelPick {
  kind: AutoTaskKind
  model: string
  provider: string
}

export interface AutoModelPickDetail extends AutoModelPick {
  attackMode?: boolean
  complexity: AutoTaskComplexity
  effort?: ReasoningEffort
  reasons: string[]
}

/** What Auto chose for each live session's latest message, keyed by runtime
 *  session id. Presentation only ("Auto · Coding"); never persisted. */
export const $autoModelPicks = atom<Record<string, AutoModelPick>>({})

/** Richer routing telemetry per session (complexity, reasons, synced effort)
 *  for tooltips & pills without altering `$autoModelPicks` identity shape. */
export const $autoModelDetails = atom<Record<string, AutoModelPickDetail>>({})

/** Session-scoped Attack Mode lock state: while active for a session, Auto-Model
 *  routes exclusively through OpenUncensored models without affecting other chats. */
export const $attackModeSessions = atom<Record<string, boolean>>({})

export function setSessionAttackMode(sessionId: string, active: boolean): void {
  const current = $attackModeSessions.get()

  if (Boolean(current[sessionId]) === active) {
    return
  }

  if (active) {
    $attackModeSessions.set({ ...current, [sessionId]: true })
  } else {
    const next = { ...current }
    delete next[sessionId]
    $attackModeSessions.set(next)
  }
}

/** Determine whether Attack Mode is active for this session's current turn. */
export function isAttackModeActiveForTurn(
  sessionId: string,
  text: string,
  messages: readonly ChatMessage[] = []
): boolean {
  if (isAttackModeExit(text)) {
    return false
  }

  if (isAttackModeTrigger(text)) {
    return true
  }

  if (messages.length > 0) {
    if (detectAttackModeFromHistory(messages)) {
      return true
    }

    const explicitlyEndedInHistory = messages.some(
      message =>
        !message.hidden &&
        message.role === 'user' &&
        message.parts.some(
          part => part.type === 'text' && typeof part.text === 'string' && isAttackModeExit(part.text)
        )
    )

    if (explicitlyEndedInHistory) {
      return false
    }
  }

  return Boolean($attackModeSessions.get()[sessionId])
}

const turnEpochBySession = new Map<string, number>()

/** The model Auto last asked each session to switch to (runtime session id). */
const autoRequestedModel = new Map<string, string>()

/** True when a switch the gateway asks to confirm is Auto's own pick for this
 *  session while Auto is on: callers apply it silently instead of prompting. */
export function isAutoModelSwitch(sessionId: null | string | undefined, model: string): boolean {
  return Boolean(sessionId && model && $autoModelEnabled.get() && autoRequestedModel.get(sessionId) === model)
}

function nextSessionEpoch(sessionId: string): number {
  const next = (turnEpochBySession.get(sessionId) ?? 0) + 1

  turnEpochBySession.set(sessionId, next)

  return next
}

function isCurrentSessionEpoch(sessionId: string, epoch: number): boolean {
  return (turnEpochBySession.get(sessionId) ?? 0) === epoch
}

export function recordAutoModelDetail(sessionId: string, detail: AutoModelPickDetail): void {
  $autoModelDetails.set({ ...$autoModelDetails.get(), [sessionId]: detail })
}

export function setAutoModelPickEffort(sessionId: string, effort: ReasoningEffort): void {
  const current = $autoModelDetails.get()[sessionId]

  if (current && current.effort !== effort) {
    $autoModelDetails.set({ ...$autoModelDetails.get(), [sessionId]: { ...current, effort } })
  }
}

export function clearAutoModelPickEffort(sessionId: string): void {
  const current = $autoModelDetails.get()[sessionId]

  if (current && current.effort !== undefined) {
    const { effort: _removed, ...rest } = current
    $autoModelDetails.set({ ...$autoModelDetails.get(), [sessionId]: rest })
  }
}

function recordPick(sessionId: string, pick: AutoModelPick, detail?: AutoModelPickDetail): void {
  const current = $autoModelPicks.get()[sessionId]

  if (current?.kind !== pick.kind || current.model !== pick.model || current.provider !== pick.provider) {
    $autoModelPicks.set({ ...$autoModelPicks.get(), [sessionId]: pick })
  }

  if (detail) {
    recordAutoModelDetail(sessionId, detail)
  }
}

function sessionRoute(sessionId: string): { messages: readonly ChatMessage[]; model: string; provider: string } {
  const slice = $sessionStates.get()[sessionId]
  const primary = sessionId === $activeSessionId.get()

  return {
    model: slice?.model || (primary ? $currentModel.get() : ''),
    provider: slice?.provider || (primary ? $currentProvider.get() : ''),
    messages: slice?.messages?.length ? slice.messages : primary ? $messages.get() : []
  }
}

/** Prefer the active owner's catalog for this session before any cached catalog. */
function cachedProviders(sessionId: string): ModelOptionProvider[] {
  const owner = { connection: $activeConnectionId.get() || null, profile: $activeGatewayProfile.get() }
  const ownerSession = queryClient.getQueryData<ModelOptionsResult>(
    modelOptionsQueryKey(owner.profile, sessionId, owner.connection)
  )
  const ownerGlobal = queryClient.getQueryData<ModelOptionsResult>(
    modelOptionsQueryKey(owner.profile, null, owner.connection)
  )

  const entries = queryClient.getQueriesData<ModelOptionsResult>({ queryKey: ['model-options'] })
  const own = entries.filter(([key]) => key[2] === sessionId).map(([, data]) => data?.providers ?? [])
  const any = entries.map(([, data]) => data?.providers ?? [])

  return (
    [ownerSession?.providers ?? [], ownerGlobal?.providers ?? [], ...own, ...any].find(
      list => list.length > 0
    ) ?? []
  )
}

function providerQuotaExhausted(provider: ModelOptionProvider): boolean {
  if (provider.limit?.scope === 'account') {
    return true
  }

  const windows = provider.usage?.windows ?? []

  if (windows.some(window => window.scope === 'account' && window.used_percent >= 100)) {
    return true
  }

  const accounts = provider.usage?.accounts

  if (accounts && accounts.length > 0 && accounts.every(acc => acc.state === 'limited' || acc.state === 'unavailable')) {
    return true
  }

  return false
}

function providerHealthPenalty(provider: ModelOptionProvider): number {
  const windows = provider.usage?.windows ?? []

  if (windows.some(window => window.used_percent >= 90)) {
    return 2
  }

  const accounts = provider.usage?.accounts

  if (accounts && accounts.some(acc => acc.state === 'ready' && (acc.windows ?? []).some(w => w.used_percent >= 90))) {
    return 1.5
  }

  return 0
}

const usable = (provider: ModelOptionProvider, unusedProviders: readonly string[]): boolean =>
  provider.authenticated !== false &&
  provider.slug.toLowerCase() !== 'moa' &&
  !unusedProviders.includes(provider.slug) &&
  !providerQuotaExhausted(provider)

function candidateFor(
  provider: ModelOptionProvider,
  model: string,
  unusedProviders: readonly string[],
  unusedModels: readonly string[],
  favoriteKeys?: ReadonlySet<string>
): AutoModelCandidate | null {
  if (!(provider.models ?? []).includes(model)) {
    return null
  }

  if ((provider.unavailable_models ?? []).includes(model)) {
    return null
  }

  if (provider.limit?.scope === 'account' || provider.limit?.models?.[model] || planBlocks(provider, model)) {
    return null
  }

  if (isModelOrProviderUnused(provider.slug, model, unusedProviders, unusedModels)) {
    return null
  }

  const healthPenalty = providerHealthPenalty(provider)
  const isFavorite = favoriteKeys ? favoriteKeys.has(favoriteModelKey(provider.slug, model)) : false

  return {
    model,
    provider: provider.slug,
    capabilities: provider.capabilities?.[model] ?? null,
    pricing: provider.pricing?.[model] ?? null,
    ...(isFavorite ? { favorite: true } : {}),
    ...(healthPenalty > 0 ? { healthPenalty } : {})
  }
}

export interface AutoModelPoolOptions {
  attackMode?: boolean
}

/**
 * The models Auto may choose from, all of them reachable and NEVER in UNUSED:
 *  - During Attack Mode: strictly restricted to usable OpenUncensored providers
 *    (with light tie-break preference for starred OpenUncensored models, and zero
 *    cross-provider fallback even if empty).
 *  - Normal Mode:
 *    1. Non-unused Favorites (when 2+ resolve, or 1+ if the current provider has none);
 *    2. Else the Edit Models shortlist of the session's current provider;
 *    3. Else the Edit Models shortlists of other healthy, non-unused providers.
 */
export function autoModelPool(
  providers: readonly ModelOptionProvider[],
  currentProvider: string,
  favorites: readonly string[] = $favoriteModels.get(),
  visible: Set<string> | null = $visibleModels.get(),
  unusedProviders: readonly string[] = $unusedProviders.get(),
  unusedModels: readonly string[] = $unusedModels.get(),
  providerOrder: readonly string[] = $providerOrder.get(),
  options?: AutoModelPoolOptions
): AutoModelCandidate[] {
  const orderedLive = applyProviderOrder(
    providers.filter(provider => usable(provider, unusedProviders)),
    providerOrder
  )
  const favoriteSet = new Set(favorites)

  const candidatesForProvider = (
    provider: ModelOptionProvider,
    ignoreVisibility = false
  ): AutoModelCandidate[] => {
    const shown = ignoreVisibility ? null : effectiveVisibleKeys(visible, [provider])

    return (provider.models ?? [])
      .filter(model => !shown || shown.has(modelVisibilityKey(provider.slug, model)))
      .map(model => candidateFor(provider, model, unusedProviders, unusedModels, favoriteSet))
      .filter((candidate): candidate is AutoModelCandidate => candidate !== null)
  }

  if (options?.attackMode) {
    const openUncensoredProviders = orderedLive.filter(provider => isOpenUncensoredProvider(provider))

    if (openUncensoredProviders.length === 0) {
      return []
    }

    const attackPool: AutoModelCandidate[] = []
    const seen = new Set<string>()
    const pushUnique = (candidate: AutoModelCandidate) => {
      const key = `${candidate.provider}::${candidate.model}`

      if (!seen.has(key)) {
        seen.add(key)
        attackPool.push(candidate)
      }
    }

    for (const provider of openUncensoredProviders) {
      const visibleCandidates = candidatesForProvider(provider, false)
      const providerCandidates =
        visibleCandidates.length > 0 ? visibleCandidates : candidatesForProvider(provider, true)

      for (const candidate of providerCandidates) {
        pushUnique(candidate)
      }
    }

    return attackPool
  }

  const bySlug = new Map(orderedLive.map(provider => [provider.slug, provider]))
  const fromFavorites: AutoModelCandidate[] = []

  for (const key of favorites) {
    const split = key.indexOf('::')

    if (split <= 0) {
      continue
    }

    const providerSlug = key.slice(0, split)
    const modelId = key.slice(split + 2)
    const provider = bySlug.get(providerSlug)
    const candidate = provider ? candidateFor(provider, modelId, unusedProviders, unusedModels, favoriteSet) : null

    if (candidate && favoriteModelKey(candidate.provider, candidate.model) === key) {
      fromFavorites.push(candidate)
    }
  }

  if (fromFavorites.length >= 2) {
    return fromFavorites
  }

  const home = orderedLive.find(provider => catalogProviderMatches(provider, currentProvider))

  if (home) {
    const homeCandidates = candidatesForProvider(home)

    if (homeCandidates.length > 0) {
      return homeCandidates
    }
  }

  if (fromFavorites.length === 1) {
    return fromFavorites
  }

  const fallbackPool: AutoModelCandidate[] = []
  const seen = new Set<string>()

  for (const provider of orderedLive) {
    for (const candidate of candidatesForProvider(provider)) {
      const key = `${candidate.provider}::${candidate.model}`

      if (!seen.has(key)) {
        seen.add(key)
        fallbackPool.push(candidate)
      }
    }
  }

  return fallbackPool
}

export interface AutoModelTurn {
  request: RequestGateway
  sessionId: string
  text: string
  images?: number
  files?: number
}

export interface AutoModelApplyResult {
  attackMode: boolean
  candidate: AutoModelCandidate
  pick: AutoModelPick
  switched: boolean
  task: AutoTaskDecision
}

/**
 * Full routing pass for a send: classifies prompt + conversation context,
 * enforces Attack-Mode OpenUncensored isolation, excludes UNUSED models/providers,
 * ranks candidates with capability/health constraints, cascades cleanly if a top
 * candidate requires confirmation or rejects switching, and protects against
 * concurrent turn races.
 */
export async function applyAutoModelForTurnDetailed(turn: AutoModelTurn): Promise<AutoModelApplyResult | null> {
  const { request, sessionId } = turn

  if (!sessionId || !$autoModelEnabled.get()) {
    return null
  }

  const epoch = nextSessionEpoch(sessionId)

  try {
    const route = sessionRoute(sessionId)
    const attackMode = isAttackModeActiveForTurn(sessionId, turn.text, route.messages)

    setSessionAttackMode(sessionId, attackMode)

    const pool = autoModelPool(
      cachedProviders(sessionId),
      route.provider,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { attackMode }
    )

    if (pool.length === 0) {
      if (attackMode && typeof window !== 'undefined') {
        notify({
          id: 'auto-model-no-openuncensored',
          kind: 'warning',
          title: 'Auto mode (Attack): no OpenUncensored models available',
          message: 'Connect OpenUncensored or move an OpenUncensored model out of UNUSED.'
        })
      }

      return null
    }

    const baseSignals = conversationSignals(route.messages)
    const ctxSignals = conversationContextSignals(route.messages)
    const previousDetail = $autoModelDetails.get()[sessionId]
    const previousPick = $autoModelPicks.get()[sessionId]

    const task = classifyTaskKind({
      text: turn.text,
      images: turn.images,
      files: turn.files,
      previousKind: previousPick?.kind ?? null,
      previousComplexity: previousDetail?.complexity ?? null,
      ...baseSignals,
      ...ctxSignals
    })

    const estimatedTokens = estimateTurnTokens(turn.text, turn.files, ctxSignals.estimatedConversationTokens)
    const rankCurrent = attackMode && !isOpenUncensoredProvider(route.provider) ? null : route
    const ranked = rankModelsForTask(task.kind, pool, rankCurrent, {
      complexity: task.complexity,
      estimatedTokens,
      secondaryKind: task.secondaryKind
    })

    if (ranked.length === 0) {
      return null
    }

    // Try up to the top 3 candidates in case a candidate refuses (`confirm_required`) or fails transiently.
    for (const { candidate } of ranked.slice(0, 3)) {
      if (!isCurrentSessionEpoch(sessionId, epoch)) {
        return null
      }

      const pick: AutoModelPick = { kind: task.kind, model: candidate.model, provider: candidate.provider }
      const same =
        candidate.provider === route.provider &&
        candidate.model.replace(/-fast$/, '') === route.model.replace(/-fast$/, '')

      if (same) {
        recordPick(sessionId, pick, {
          ...pick,
          attackMode,
          complexity: task.complexity,
          reasons: task.reasons
        })

        return { attackMode, candidate, pick, switched: false, task }
      }

      // Auto's own switches never stop to ask: turning Auto on is the go-ahead for
      // the models it picks from the person's own list. This pre-confirms only this
      // session switch (a deferred one too); manual picks and the global setting keep
      // their large-context / expensive-model prompts.
      autoRequestedModel.set(sessionId, candidate.model)

      const switchParams = {
        session_id: sessionId,
        key: 'model',
        value: `${candidate.model} --provider ${candidate.provider} --session`,
        confirm_expensive_model: true
      }

      let result = await request<{ confirm_required?: boolean } | undefined>('config.set', switchParams)

      // The owner protocol hands out a one-time token on the first ask; the same
      // pre-confirmed request resends it (api/canonical-protocol.ts confirmedModel).
      if (result?.confirm_required && isCurrentSessionEpoch(sessionId, epoch)) {
        result = await request<{ confirm_required?: boolean } | undefined>('config.set', switchParams)
      }

      if (!isCurrentSessionEpoch(sessionId, epoch)) {
        return null
      }

      if (result?.confirm_required) {
        continue
      }

      if (sessionId === $activeSessionId.get()) {
        setCurrentModelTransient(candidate.model)
        setCurrentProviderTransient(candidate.provider)
      }

      if ($sessionStates.get()[sessionId]) {
        sessionTileDelegate()?.updateSession(sessionId, state => ({
          ...state,
          model: candidate.model,
          provider: candidate.provider,
          reasoningEffortWire: ''
        }))
      }

      void queryClient.invalidateQueries({
        predicate: query => query.queryKey[0] === 'model-options' && query.queryKey[2] === sessionId
      })

      recordPick(sessionId, pick, {
        ...pick,
        attackMode,
        complexity: task.complexity,
        reasons: task.reasons
      })

      return { attackMode, candidate, pick, switched: true, task }
    }

    return null
  } catch (error) {
    console.warn('[auto-model] could not pick a model for this turn', error)

    return null
  }
}

/**
 * Before a send: when Auto model is on, classify the message, rank the pool, and
 * switch the session to the winner (session-only). Returns `{ kind, model, provider }`
 * or null when Auto is off or nothing applies.
 */
export async function applyAutoModelForTurn(turn: AutoModelTurn): Promise<AutoModelPick | null> {
  const result = await applyAutoModelForTurnDetailed(turn)

  return result?.pick ?? null
}
