import { useEffect } from 'react'
import { useStore } from '@nanostores/react'
import { atom, computed } from 'nanostores'

import type { SessionInfo } from '@/types/hermes'

import { getCronJobs } from '@/api/cron'
import { $cronSessions, $sessions } from '@/store/session'

/**
 * COEL background-run indicator. The sidebar strip carries an unclickable
 * COEL tab (see controller.tsx) whose dot/label go green while coel is
 * working and red when idle — a passive status light, not a pane: activation
 * is suppressed (`tabInert`) because there is nothing to show, only a state
 * to reflect.
 *
 * Two sources, ORed:
 *  - the cron ledger (polled): any `*coel*` job with a claimed/running
 *    execution — authoritative for scheduled runs;
 *  - live session rows (already in memory via the sidebar's slices): any
 *    coel-named session inside the backend's activity window — covers coel
 *    driven as a plain session or subagent parent, which the ledger never
 *    records.
 */

const COEL_POLL_MS = 10_000
// Ledger statuses meaning "a run is in flight" (cron.jobs.list_jobs semantics:
// claimed = an owner took the attempt, running = it is executing now).
const LIVE_STATUSES = new Set(['claimed', 'running'])

export const $cronLedgerRunning = atom(false)

const isCoelJob = (name: null | string | undefined) => Boolean(name && name.toLowerCase().includes('coel'))

async function pollCoelOnce() {
  try {
    const jobs = await getCronJobs()

    $cronLedgerRunning.set(
      jobs.some(
        job =>
          isCoelJob(job.name) &&
          LIVE_STATUSES.has((job.live_execution ?? job.latest_execution)?.status ?? '')
      )
    )
  } catch {
    // Gateway unreachable or the endpoint moved: keep the last known state —
    // a status light must not flap to red on a transient network hiccup.
  }
}

let pollStarted = false

const namesCoel = (row: SessionInfo) => /coel/i.test(row.title ?? '')

/** Any listed coel session the backend still counts as active (its rolling
 *  activity window — a run inside a long tool call stays lit). */
const $sessionCoelRunning = computed([$sessions, $cronSessions], (rows, cronRows) =>
  [...rows, ...cronRows].some(row => namesCoel(row) && row.is_active)
)

export const $coelRunning = computed([$cronLedgerRunning, $sessionCoelRunning], (ledger, sessions) => ledger || sessions)

/** Start the shared poll loop once; every subscriber just rides it. */
export function ensureCoelPolling() {
  if (pollStarted) {
    return
  }

  pollStarted = true
  void pollCoelOnce()
  setInterval(pollCoelOnce, COEL_POLL_MS)
}

/** Subscribes a mount to the shared poll loop — call in a tab status component. */
export function useCoelStatus() {
  useEffect(ensureCoelPolling, [])

  return useStore($coelRunning)
}

const ACTIVE_COLOR = 'var(--ui-status-success, #3fb950)'
const IDLE_COLOR = 'var(--ui-status-danger, #e5534b)'

/** The lead dot on the COEL tab: green while a run is in flight, red when idle. */
export function CoelStatusDot() {
  const running = useCoelStatus()
  const color = running ? ACTIVE_COLOR : IDLE_COLOR

  return (
    <span
      aria-hidden="true"
      className="size-1.5 shrink-0 rounded-full"
      data-coel-active={running || undefined}
      style={{ backgroundColor: color, boxShadow: `0 0 0 2px color-mix(in srgb, ${color} 25%, transparent)` }}
    />
  )
}

/** The COEL tab label itself, tinted the same green/red as the dot. */
export function CoelStatusTabTitle() {
  const running = useCoelStatus()

  return (
    <span
      className="uppercase tracking-wide"
      data-coel-active={running || undefined}
      style={{ color: running ? ACTIVE_COLOR : IDLE_COLOR }}
    >
      COEL
    </span>
  )
}
