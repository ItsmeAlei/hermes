import { useEffect, useState } from 'react'

import type { ClientSessionState } from '@/app/types'
import { useI18n } from '@/i18n'
import { useStoreSelector } from '@/lib/use-session-slice'
import { formatElapsed, formatRemaining } from '@/store/background-eta'
import { $sessionStates } from '@/store/session-states'
import { expectedTurnMs, projectTurnEta, type TurnEta } from '@/store/turn-eta'

const TICK_MS = 1_000

interface BusyTurn {
  model: string
  startedAt: number
}

/** Every turn Hermes is working on right now, as (start, model). Interned by
 *  a string key so the selector bails out until a turn starts or ends. */
const busyTurnCache = new Map<string, readonly BusyTurn[]>()

export function busyTurnsOf(states: Readonly<Record<string, ClientSessionState | undefined>>): readonly BusyTurn[] {
  const turns: BusyTurn[] = []

  for (const state of Object.values(states)) {
    if (state?.busy && typeof state.turnStartedAt === 'number') {
      turns.push({ model: state.model ?? '', startedAt: state.turnStartedAt })
    }
  }

  turns.sort((a, b) => a.startedAt - b.startedAt || a.model.localeCompare(b.model))
  const key = turns.map(turn => `${turn.startedAt}|${turn.model}`).join('\n')
  let cached = busyTurnCache.get(key)

  if (!cached) {
    if (busyTurnCache.size > 64) {
      busyTurnCache.clear()
    }

    cached = turns
    busyTurnCache.set(key, cached)
  }

  return cached
}

/** When everything running is expected to be done: the turn that finishes
 *  last. An overdue turn outranks any countdown (it is the one holding Hermes). */
export function latestTurnEta(turns: readonly BusyTurn[], now: number): null | TurnEta {
  let latest: null | TurnEta = null

  for (const turn of turns) {
    const eta = projectTurnEta(turn.startedAt, Math.max(now, turn.startedAt), expectedTurnMs(turn.model))

    if (
      !latest ||
      (eta.kind === 'overdue' && (latest.kind !== 'overdue' || eta.ms > latest.ms)) ||
      (eta.kind === 'remaining' && latest.kind === 'remaining' && eta.ms > latest.ms)
    ) {
      latest = eta
    }
  }

  return latest
}

/** "3 Running tasks · ~2m left" beside the green home icon while Hermes works.
 *  `count` is the home profile's working sessions (the same count that turns
 *  the icon green); the ETA is the latest-finishing turn's projection, the same
 *  one the ETA line above the composer uses. Left off when no turn has a start
 *  time yet. */
export function HomeTurnEta({ count }: { count: number }) {
  const { t } = useI18n()
  const s = t.statusStack
  const turns = useStoreSelector($sessionStates, busyTurnsOf)
  const [now, setNow] = useState(() => Date.now())
  const active = turns.length > 0

  useEffect(() => {
    if (!active) {
      return
    }

    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), TICK_MS)

    return () => clearInterval(timer)
  }, [active])

  const eta = latestTurnEta(turns, now)
  const tasks = Math.max(count, turns.length)

  if (tasks === 0) {
    return null
  }

  const label = `${tasks} Running ${tasks === 1 ? 'task' : 'tasks'}`
  const etaText = !eta
    ? null
    : eta.kind === 'remaining'
      ? s.timeLeft(formatRemaining(eta.ms))
      : s.runningFor(formatElapsed(eta.ms))
  const text = etaText ? `${label} · ${etaText}` : label

  return (
    <span
      className="flex shrink-0 items-center gap-1 whitespace-nowrap px-0.5 text-[0.6875rem] text-(--ui-green) tabular-nums"
      data-slot="home-turn-eta"
    >
      {/* Glowing blue arc that spins while Hermes works (.home-eta-spinner in styles.css). */}
      <span aria-hidden="true" className="home-eta-spinner" data-slot="home-turn-eta-spinner" />
      <span>{text}</span>
    </span>
  )
}
