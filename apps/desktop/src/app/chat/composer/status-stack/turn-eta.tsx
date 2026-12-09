import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'

import { useSessionView } from '@/app/chat/session-view'
import { Codicon } from '@/components/ui/codicon'
import { useI18n } from '@/i18n'
import { useStoreSelector } from '@/lib/use-session-slice'
import { cn } from '@/lib/utils'
import { formatElapsed, formatRemaining } from '@/store/background-eta'
import { $gatewayRetrying } from '@/store/gateway-retrying'
import { $approvalRequests } from '@/store/prompts'
import { $sessionStates } from '@/store/session-states'
import {
  $sessionRetryAt,
  advanceTaskPause,
  pickRoadblock,
  resetTaskPause,
  roadblockStalls
} from '@/store/task-roadblocks'
import { expectedTurnMs, projectTurnEta, recordTurnDuration } from '@/store/turn-eta'

const TICK_MS = 1_000

/** One stall clock per turn: a new prompt starts a fresh one. */
const turnPauseKey = (sessionId: null | string, startedAt: number) => `turn|${sessionId ?? ''}|${startedAt}`

const clockTime = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

interface TurnEtaLineProps {
  /** Runtime id: approvals, clarify prompts and retries are keyed by it. */
  sessionId: null | string
}

/**
 * "ETA 3:24 PM · ~2m left" for the turn Hermes is working on, shown from the
 * moment a prompt starts. The projection comes from how long finished turns
 * took on this machine (store/turn-eta.ts); a roadblock holds the countdown
 * and moves the finish later. A turn that finishes on its own is recorded as
 * the next basis; a cancelled one is not.
 */
export function TurnEtaLine({ sessionId }: TurnEtaLineProps) {
  const { t } = useI18n()
  const s = t.statusStack
  const view = useSessionView()
  const busy = useStore(view.$busy)
  const startedAt = useStore(view.$turnStartedAt)
  const model = useStore(view.$model)
  const state = useStoreSelector($sessionStates, states => (sessionId ? states[sessionId] : undefined))
  const approval = useStoreSelector($approvalRequests, all => Boolean(sessionId && all[sessionId]))
  const retryAt = useStoreSelector($sessionRetryAt, all => (sessionId ? all[sessionId] : undefined))
  const reconnecting = useStore($gatewayRetrying)
  const [now, setNow] = useState(() => Date.now())
  const working = busy && startedAt !== null
  // The projection is fixed when the turn starts, so it counts down steadily.
  const [expected, setExpected] = useState<{ ms: number; startedAt: number } | null>(null)

  if (working && expected?.startedAt !== startedAt) {
    setExpected({ ms: expectedTurnMs(model), startedAt })
  }

  const roadblock = working
    ? pickRoadblock(
        {
          approval,
          failed: false,
          fallback: Boolean(state?.fallbackRoute),
          input: Boolean(state?.needsInput),
          reconnecting,
          retryAt
        },
        now
      )
    : null

  // The recorder below closes and clears this clock when the turn ends.
  const pausedMs = working ? advanceTaskPause(turnPauseKey(sessionId, startedAt), roadblockStalls(roadblock), now) : 0

  useEffect(() => {
    if (!working) {
      return
    }

    const tick = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        setNow(Date.now())
      }
    }

    setNow(Date.now())
    const timer = setInterval(tick, TICK_MS)
    document.addEventListener('visibilitychange', tick)

    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [working])

  if (!working || !expected) {
    return null
  }

  const eta = projectTurnEta(startedAt, Math.max(now, startedAt), expected.ms, pausedMs)

  const text =
    eta.kind === 'remaining'
      ? s.turnEta(clockTime(eta.finishAt), s.timeLeft(formatRemaining(eta.ms)))
      : s.turnOverdue(formatElapsed(eta.ms))

  return (
    <div
      className="flex items-center gap-1.5 px-3 py-1 text-[0.72rem] text-muted-foreground tabular-nums"
      data-roadblock={roadblock ?? undefined}
      data-slot="turn-eta"
    >
      <Codicon className="text-muted-foreground/70" name="clock" size="0.8rem" />
      <span>{text}</span>
      {roadblock && (
        <span
          className={cn(
            'text-[0.68rem]',
            roadblockStalls(roadblock) ? 'text-amber-500/90' : 'text-muted-foreground/70'
          )}
          data-slot="turn-eta-roadblock"
        >
          · {s.roadblock[roadblock]}
        </span>
      )}
    </div>
  )
}

/**
 * Learns how long turns take. Lives on the always-mounted status stack, not on
 * the ETA line, which leaves the screen the moment its turn ends. A turn that
 * finishes on its own becomes a sample, minus the time it stood on a roadblock;
 * a cancelled one (Stop, Esc, interrupt) never does, and neither does a turn
 * that only left the screen because another session was opened.
 */
interface LiveTurn {
  interrupted: boolean
  model: string
  sessionId: null | string
  startedAt: number
}

export function useTurnDurationRecorder(sessionId: null | string): void {
  const view = useSessionView()
  const busy = useStore(view.$busy)
  const startedAt = useStore(view.$turnStartedAt)
  const model = useStore(view.$model)
  const interrupted = useStoreSelector($sessionStates, states => Boolean(sessionId && states[sessionId]?.interrupted))
  const working = busy && startedAt !== null

  // The turn being watched, captured while it runs and read once it ends.
  const [live, setLive] = useState<LiveTurn | null>(null)

  if (working) {
    const same = live?.sessionId === sessionId && live.startedAt === startedAt
    const next = { interrupted: interrupted || Boolean(same && live?.interrupted), model, sessionId, startedAt }

    if (!same || live?.interrupted !== next.interrupted || live.model !== model) {
      setLive(next)
    }
  }

  useEffect(() => {
    if (working || !live) {
      return
    }

    setLive(null)
    const key = turnPauseKey(live.sessionId, live.startedAt)
    const now = Date.now()
    const pausedMs = advanceTaskPause(key, false, now)
    resetTaskPause(key)

    if (live.sessionId === sessionId && !live.interrupted && !interrupted) {
      recordTurnDuration(now - live.startedAt - pausedMs, live.model)
    }
  }, [working, live, sessionId, interrupted])
}
