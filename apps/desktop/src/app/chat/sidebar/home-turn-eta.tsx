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

/** "~2m left" beside the green home icon while Hermes works; nothing when idle.
 *  Uses the same turn projection as the ETA line above the composer. */
export function HomeTurnEta() {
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

  if (!eta) {
    return null
  }

  const raw = eta.kind === 'remaining' ? s.timeLeft(formatRemaining(eta.ms)) : s.runningFor(formatElapsed(eta.ms))
  // Sentence case beside the icon ("Running 9m"); the shared string stays lower
  // case for the composer tray, where it follows other text.
  const text = raw.charAt(0).toLocaleUpperCase() + raw.slice(1)

  return (
    <span
      className="flex shrink-0 items-center gap-1 whitespace-nowrap px-0.5 text-[0.6875rem] text-(--ui-green) tabular-nums"
      data-slot="home-turn-eta"
    >
      {/* Glowing blue arc that spins while Hermes works; static under reduced motion. */}
      <span
        aria-hidden="true"
        className="size-2.5 shrink-0 animate-spin rounded-full border-[1.5px] border-transparent border-r-sky-400 border-t-sky-400 drop-shadow-[0_0_3px_rgb(56_189_248)] [animation-duration:0.9s] motion-reduce:animate-none"
        data-slot="home-turn-eta-spinner"
      />
      <span>{text}</span>
    </span>
  )
}
