import type { ModelOptionProvider, ModelOptionsResult } from '@hermes/shared'
import { atom } from 'nanostores'

import { conversationSignals } from '@/lib/auto-effort'
import { type AutoModelCandidate, type AutoTaskKind, classifyTaskKind, rankModelsForTask } from '@/lib/auto-model'
import type { ChatMessage } from '@/lib/chat-messages'
import { queryClient } from '@/lib/query-client'
import { persistBoolean, storedBoolean } from '@/lib/storage'

import { $favoriteModels, favoriteModelKey } from './favorite-models'
import { $visibleModels, effectiveVisibleKeys, modelVisibilityKey } from './model-visibility'
import {
  $activeSessionId,
  $currentModel,
  $currentProvider,
  $messages,
  setCurrentModelTransient,
  setCurrentProviderTransient
} from './session'
import { $sessionStates, sessionTileDelegate } from './session-states'

type RequestGateway = <T>(method: string, params?: Record<string, unknown>) => Promise<T>

const STORAGE_KEY = 'hermes.desktop.auto-model'

/**
 * Auto model: one desktop-wide switch (the "Auto" row at the top of the model
 * picker). While on, each send picks a model from the person's own configured
 * models by task kind (lib/auto-model.ts) and puts it on the session first, as
 * a session-only switch: Auto never rewrites the profile default. A model
 * picked by hand turns it off (leaveAutoModel).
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

/** What Auto chose for each live session's latest message, keyed by runtime
 *  session id. Presentation only ("Auto · Coding"); never persisted. */
export const $autoModelPicks = atom<Record<string, AutoModelPick>>({})

function recordPick(sessionId: string, pick: AutoModelPick): void {
  const current = $autoModelPicks.get()[sessionId]

  if (current?.kind !== pick.kind || current.model !== pick.model || current.provider !== pick.provider) {
    $autoModelPicks.set({ ...$autoModelPicks.get(), [sessionId]: pick })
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

/** The richest catalog cached for this session, else any cached catalog. */
function cachedProviders(sessionId: string): ModelOptionProvider[] {
  const entries = queryClient.getQueriesData<ModelOptionsResult>({ queryKey: ['model-options'] })
  const own = entries.filter(([key]) => key[2] === sessionId).map(([, data]) => data?.providers ?? [])
  const any = entries.map(([, data]) => data?.providers ?? [])

  return [...own, ...any].find(list => list.length > 0) ?? []
}

const usable = (provider: ModelOptionProvider): boolean =>
  provider.authenticated !== false && provider.slug.toLowerCase() !== 'moa'

function candidateFor(provider: ModelOptionProvider, model: string): AutoModelCandidate | null {
  if (!(provider.models ?? []).includes(model)) {
    return null
  }

  if ((provider.unavailable_models ?? []).includes(model)) {
    return null
  }

  if (provider.limit?.scope === 'account' || provider.limit?.models?.[model]) {
    return null
  }

  return {
    model,
    provider: provider.slug,
    capabilities: provider.capabilities?.[model] ?? null,
    pricing: provider.pricing?.[model] ?? null
  }
}

/**
 * The models Auto may choose from, all of them the person's own and reachable:
 *  1. their Favorites (when two or more resolve), in starred order;
 *  2. else the Edit Models shortlist of the provider the session runs on.
 * Exported for tests.
 */
export function autoModelPool(
  providers: readonly ModelOptionProvider[],
  currentProvider: string,
  favorites: readonly string[] = $favoriteModels.get(),
  visible: Set<string> | null = $visibleModels.get()
): AutoModelCandidate[] {
  const live = providers.filter(usable)
  const bySlug = new Map(live.map(provider => [provider.slug, provider]))
  const fromFavorites: AutoModelCandidate[] = []

  for (const key of favorites) {
    const split = key.indexOf('::')
    const provider = bySlug.get(key.slice(0, split))
    const candidate = provider ? candidateFor(provider, key.slice(split + 2)) : null

    if (candidate && favoriteModelKey(candidate.provider, candidate.model) === key) {
      fromFavorites.push(candidate)
    }
  }

  if (fromFavorites.length >= 2) {
    return fromFavorites
  }

  const home = bySlug.get(currentProvider)

  if (!home) {
    return []
  }

  const shown = effectiveVisibleKeys(visible, [home])

  return (home.models ?? [])
    .filter(model => shown.has(modelVisibilityKey(home.slug, model)))
    .map(model => candidateFor(home, model))
    .filter((candidate): candidate is AutoModelCandidate => candidate !== null)
}

export interface AutoModelTurn {
  request: RequestGateway
  sessionId: string
  text: string
  images?: number
  files?: number
}

/**
 * Before a send: when Auto model is on, classify the message, rank the pool, and
 * switch the session to the winner (session-only). Returns the pick, or null
 * when Auto is off or nothing applies. Never blocks or fails a send: no write
 * when the session already runs the winner, and any failure keeps the current
 * model.
 */
export async function applyAutoModelForTurn(turn: AutoModelTurn): Promise<AutoModelPick | null> {
  const { request, sessionId } = turn

  if (!sessionId || !$autoModelEnabled.get()) {
    return null
  }

  try {
    const route = sessionRoute(sessionId)
    const pool = autoModelPool(cachedProviders(sessionId), route.provider)

    if (pool.length === 0) {
      return null
    }

    const { kind } = classifyTaskKind({
      text: turn.text,
      images: turn.images,
      files: turn.files,
      previousKind: $autoModelPicks.get()[sessionId]?.kind ?? null,
      ...conversationSignals(route.messages)
    })

    const best = rankModelsForTask(kind, pool, route)[0]?.candidate

    if (!best) {
      return null
    }

    const pick: AutoModelPick = { kind, model: best.model, provider: best.provider }
    const same =
      best.provider === route.provider && best.model.replace(/-fast$/, '') === route.model.replace(/-fast$/, '')

    if (!same) {
      const result = await request<{ confirm_required?: boolean } | undefined>('config.set', {
        session_id: sessionId,
        key: 'model',
        value: `${best.model} --provider ${best.provider} --session`
      })

      // An expensive model wants a confirmation: Auto never answers that for the person.
      if (result?.confirm_required) {
        return null
      }

      if (sessionId === $activeSessionId.get()) {
        setCurrentModelTransient(best.model)
        setCurrentProviderTransient(best.provider)
      }

      if ($sessionStates.get()[sessionId]) {
        sessionTileDelegate()?.updateSession(sessionId, state => ({
          ...state,
          model: best.model,
          provider: best.provider,
          reasoningEffortWire: ''
        }))
      }

      void queryClient.invalidateQueries({
        predicate: query => query.queryKey[0] === 'model-options' && query.queryKey[2] === sessionId
      })
    }

    recordPick(sessionId, pick)

    return pick
  } catch (error) {
    console.warn('[auto-model] could not pick a model for this turn', error)

    return null
  }
}
