import { atom } from 'nanostores'

/**
 * What a session's current task is stuck on, for the ETA above the composer.
 * While a blocking roadblock lasts the countdown stands still, so the ETA moves
 * later by exactly the time lost instead of running out while nothing could
 * progress. Kept out of session.ts so tests that mock it need not name these.
 */

export type TaskRoadblock = 'approval' | 'failed' | 'fallback' | 'input' | 'reconnecting' | 'retrying'

/** How long a "Retrying request..." status line counts as the session being stuck. */
export const RETRY_WINDOW_MS = 30_000

/** Epoch ms of each runtime session's newest retry status line. */
export const $sessionRetryAt = atom<Record<string, number>>({})

/** The gateway said it is retrying a request for this session (auth refresh, provider error). */
export function noteSessionRetry(sessionId: string, at = Date.now()): void {
  $sessionRetryAt.set({ ...$sessionRetryAt.get(), [sessionId]: at })
}

/** Status lines the agent prints when a request failed and is being sent again. */
export const isRetryStatus = (text: string): boolean => /\bretr(?:y|ying|ied)\b/i.test(text)

export interface RoadblockSignals {
  approval: boolean
  /** A background run in this group exited non-zero while the rest still run. */
  failed: boolean
  fallback: boolean
  input: boolean
  reconnecting: boolean
  retryAt?: number
}

/** The most urgent roadblock first: one the user must clear, then the connection, then the rest. */
export function pickRoadblock(signals: RoadblockSignals, now: number): TaskRoadblock | null {
  if (signals.approval) {
    return 'approval'
  }

  if (signals.input) {
    return 'input'
  }

  if (signals.reconnecting) {
    return 'reconnecting'
  }

  if (signals.retryAt !== undefined && now - signals.retryAt < RETRY_WINDOW_MS) {
    return 'retrying'
  }

  if (signals.fallback) {
    return 'fallback'
  }

  return signals.failed ? 'failed' : null
}

/** A fallback model still makes progress and a failed sibling run stops nothing: only these stall. */
export const roadblockStalls = (roadblock: TaskRoadblock | null): boolean =>
  roadblock === 'approval' || roadblock === 'input' || roadblock === 'reconnecting' || roadblock === 'retrying'

interface PauseEntry {
  pausedMs: number
  since: number | null
}

const pauses = new Map<string, PauseEntry>()

/**
 * Advance one session's stall clock and return the total time it has stood
 * still. Per session, so a split view's two composers keep their own clocks.
 */
export function advanceTaskPause(key: string, stalled: boolean, now: number): number {
  const entry = pauses.get(key) ?? { pausedMs: 0, since: null }

  if (stalled && entry.since === null) {
    entry.since = now
  } else if (!stalled && entry.since !== null) {
    entry.pausedMs += Math.max(0, now - entry.since)
    entry.since = null
  }

  pauses.set(key, entry)

  return entry.pausedMs + (entry.since === null ? 0 : Math.max(0, now - entry.since))
}

/** The task ended: the next one starts with a clean clock. */
export function resetTaskPause(key: string): void {
  pauses.delete(key)
}
