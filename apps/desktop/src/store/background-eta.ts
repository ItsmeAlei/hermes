import { readKey, writeKey } from '@/lib/storage'

import type { ComposerStatusItem } from './composer-status'

/**
 * Time-left estimates for the composer's background group. A process gets an
 * ETA only from a real basis: a bare `sleep N`, or how long the same command
 * took when it last finished cleanly on this machine. Anything else shows how
 * long it has been running, never an invented number.
 */

const STORAGE_KEY = 'hermes.desktop.backgroundDurations.v1'
const MAX_COMMANDS = 50
const MAX_SAMPLES = 5
// Sub-second runs say nothing about the next one and only churn storage.
const MIN_SAMPLE_MS = 1_000

type DurationHistory = Record<string, number[]>

const commandKey = (command: string) => command.trim().replace(/\s+/g, ' ')

function readHistory(): DurationHistory {
  try {
    const parsed: unknown = JSON.parse(readKey(STORAGE_KEY) ?? '{}')

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as DurationHistory) : {}
  } catch {
    return {}
  }
}

/** Remember how long a cleanly finished command took (newest last, capped). */
export function recordBackgroundRun(command: string, durationMs: number): void {
  const key = commandKey(command)

  if (!key || !Number.isFinite(durationMs) || durationMs < MIN_SAMPLE_MS) {
    return
  }

  const history = readHistory()
  const samples = [...(Array.isArray(history[key]) ? history[key] : []), Math.round(durationMs)].slice(-MAX_SAMPLES)
  delete history[key]
  history[key] = samples
  // Insertion order is recency: drop the least recently finished commands.
  const keys = Object.keys(history)
  const trimmed = Object.fromEntries(keys.slice(-MAX_COMMANDS).map(k => [k, history[k]]))

  writeKey(STORAGE_KEY, JSON.stringify(trimmed))
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)

  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

const SLEEP_UNIT_MS: Record<string, number> = { '': 1_000, d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 }

/** `sleep 90`, `sleep 5m`: the whole command is a timer, so its length is known. */
function sleepDurationMs(command: string): number | undefined {
  const match = /^sleep\s+(\d+(?:\.\d+)?)([smhd]?)$/.exec(commandKey(command))

  return match ? Number(match[1]) * SLEEP_UNIT_MS[match[2]!]! : undefined
}

/** How long this command is expected to take, or undefined with no basis. */
export function expectedDurationMs(command: string): number | undefined {
  const sleep = sleepDurationMs(command)

  if (sleep !== undefined) {
    return sleep
  }

  const samples = readHistory()[commandKey(command)]
  const valid = Array.isArray(samples) ? samples.filter(n => typeof n === 'number' && n > 0) : []

  return valid.length > 0 ? median(valid) : undefined
}

export type BackgroundEta =
  | { kind: 'elapsed'; ms: number }
  | { kind: 'overdue'; ms: number }
  | { kind: 'remaining'; ms: number }

/**
 * One figure for the whole group: the longest time left when every running
 * process has an estimate it has not yet overrun. A run past its estimate is
 * `overdue` and one with no basis reads `elapsed`; both carry the longest real
 * elapsed time. Null when nothing running carries a start time.
 *
 * `pausedMs` is time the session spent stuck on a roadblock (an approval, a
 * reconnect, a retry): the countdown stands still for it, so the ETA moves
 * later instead of running out while nothing could progress.
 */
export function backgroundEta(
  items: readonly ComposerStatusItem[],
  now: number,
  expected: (command: string) => number | undefined = expectedDurationMs,
  pausedMs = 0
): BackgroundEta | null {
  const running = items.filter(item => item.type === 'background' && item.state === 'running')
  let longestRemaining = 0
  let longestElapsed: number | undefined
  let allEstimated = running.length > 0
  let overdue = false

  for (const item of running) {
    const elapsed = item.startedAt === undefined ? undefined : Math.max(0, now - item.startedAt)
    const total = elapsed === undefined ? undefined : expected(item.command ?? item.title)

    if (elapsed !== undefined) {
      longestElapsed = Math.max(longestElapsed ?? 0, elapsed)
    }

    if (elapsed === undefined || total === undefined) {
      allEstimated = false

      continue
    }

    // The pause can only hold back time this run has actually been running.
    const counted = elapsed - Math.min(Math.max(0, pausedMs), elapsed)

    if (total <= counted) {
      overdue = true
      allEstimated = false
    } else {
      longestRemaining = Math.max(longestRemaining, total - counted)
    }
  }

  if (allEstimated) {
    return { kind: 'remaining', ms: longestRemaining }
  }

  if (longestElapsed === undefined) {
    return null
  }

  return { kind: overdue ? 'overdue' : 'elapsed', ms: longestElapsed }
}

const hoursMinutes = (totalMinutes: number) => {
  const h = Math.floor(totalMinutes / 60)
  const m = totalMinutes % 60

  return h > 0 ? (m > 0 ? `${h}h ${m}m` : `${h}h`) : `${m}m`
}

/** Elapsed reads exactly: `45s`, `3m`, `1h 5m`. */
export function formatElapsed(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000)

  return seconds < 60 ? `${seconds}s` : hoursMinutes(Math.floor(seconds / 60))
}

/** Time left rounds UP to the minute so it only ever counts down: `<1m`, `~3m`. */
export function formatRemaining(ms: number): string {
  return ms < 60_000 ? '<1m' : `~${hoursMinutes(Math.ceil(ms / 60_000))}`
}
