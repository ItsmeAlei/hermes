import { readKey, writeKey } from '@/lib/storage'

/**
 * A projected finish for the turn Hermes is working on. The basis is how long
 * turns took on this machine: the median of the last few that finished on
 * their own (cancelled turns are never recorded), per model once that model
 * has enough runs, otherwise across all models. Before any turn has finished
 * the projection starts from a fixed one-minute prior, so a turn always shows
 * an ETA from its first second.
 */

const STORAGE_KEY = 'hermes.desktop.turnDurations.v1'
const ALL_MODELS = '*'
const MAX_SAMPLES = 10
const MAX_MODELS = 20
const MIN_MODEL_SAMPLES = 3
// A turn that ends in under a second is an error or a no-op, not a signal.
const MIN_SAMPLE_MS = 1_000
// Turns that ran for hours (left open, a stuck socket) would drag the median.
const MAX_SAMPLE_MS = 6 * 3_600_000

export const DEFAULT_TURN_MS = 60_000

type TurnHistory = Record<string, number[]>

const modelKey = (model: string | undefined) => model?.trim().toLowerCase() || ''

function readHistory(): TurnHistory {
  try {
    const parsed: unknown = JSON.parse(readKey(STORAGE_KEY) ?? '{}')

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as TurnHistory) : {}
  } catch {
    return {}
  }
}

const samplesOf = (history: TurnHistory, key: string) =>
  Array.isArray(history[key]) ? history[key].filter(n => typeof n === 'number' && n > 0) : []

const push = (history: TurnHistory, key: string, ms: number) => {
  const samples = [...samplesOf(history, key), ms].slice(-MAX_SAMPLES)
  delete history[key]
  history[key] = samples
}

/** Remember how long a turn that finished on its own took (newest last, capped). */
export function recordTurnDuration(durationMs: number, model?: string): void {
  if (!Number.isFinite(durationMs) || durationMs < MIN_SAMPLE_MS || durationMs > MAX_SAMPLE_MS) {
    return
  }

  const ms = Math.round(durationMs)
  const history = readHistory()
  const key = modelKey(model)

  push(history, ALL_MODELS, ms)

  if (key) {
    push(history, key, ms)
  }

  // Insertion order is recency; the all-models row always survives the trim.
  const keys = Object.keys(history).filter(k => k !== ALL_MODELS)
  const kept = keys.slice(-MAX_MODELS)
  const trimmed = Object.fromEntries([ALL_MODELS, ...kept].map(k => [k, history[k]]))

  writeKey(STORAGE_KEY, JSON.stringify(trimmed))
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)

  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

/** How long the next turn is expected to take. */
export function expectedTurnMs(model?: string): number {
  const history = readHistory()
  const own = samplesOf(history, modelKey(model))

  if (own.length >= MIN_MODEL_SAMPLES) {
    return median(own)
  }

  const all = samplesOf(history, ALL_MODELS)

  return all.length > 0 ? median(all) : DEFAULT_TURN_MS
}

export type TurnEta = { kind: 'overdue'; ms: number } | { finishAt: number; kind: 'remaining'; ms: number }

/**
 * Where the turn stands against its projection. `pausedMs` is time spent on a
 * roadblock (an approval, a question, a reconnect): the countdown stands still
 * for it, so the finish moves later instead of running out while nothing moves.
 */
export function projectTurnEta(startedAt: number, now: number, expectedMs: number, pausedMs = 0): TurnEta {
  const elapsed = Math.max(0, now - startedAt)
  const counted = elapsed - Math.min(Math.max(0, pausedMs), elapsed)
  const remaining = expectedMs - counted

  return remaining > 0
    ? { finishAt: now + remaining, kind: 'remaining', ms: remaining }
    : { kind: 'overdue', ms: elapsed }
}
