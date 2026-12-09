import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'

import { useI18n } from '@/i18n'
import { useStoreSelector } from '@/lib/use-session-slice'
import { cn } from '@/lib/utils'
import { backgroundEta, formatElapsed, formatRemaining } from '@/store/background-eta'
import type { ComposerStatusItem } from '@/store/composer-status'
import { $gatewayRetrying } from '@/store/gateway-retrying'
import { $approvalRequests } from '@/store/prompts'
import { $sessions, sessionMatchesStoredId } from '@/store/session'
import { $sessionStates } from '@/store/session-states'
import {
  $sessionRetryAt,
  advanceTaskPause,
  pickRoadblock,
  resetTaskPause,
  roadblockStalls,
  type TaskRoadblock
} from '@/store/task-roadblocks'

const TICK_MS = 1_000

interface SessionTaskEtaProps {
  items: readonly ComposerStatusItem[]
  /** Runtime id: approvals, clarify prompts, retries and fallbacks are keyed by it. */
  sessionId: null | string
  /** Stored id: names the session and keeps its stall clock across a runtime rebind. */
  storedSessionId: null | string
}

/** The session's title as the sidebar shows it, '' while it has none. */
function useSessionName(storedSessionId: null | string): string {
  return useStoreSelector($sessions, sessions => {
    if (!storedSessionId) {
      return ''
    }

    const row = sessions.find(session => sessionMatchesStoredId(session, storedSessionId))

    return row?.title?.trim() || row?.preview?.trim() || ''
  })
}

/** Everything that can stall this session's task, most urgent first. */
function useRoadblock(
  sessionId: null | string,
  items: readonly ComposerStatusItem[],
  now: number
): TaskRoadblock | null {
  const approval = useStoreSelector($approvalRequests, all => Boolean(sessionId && all[sessionId]))
  const state = useStoreSelector($sessionStates, states => (sessionId ? states[sessionId] : undefined))
  const retryAt = useStoreSelector($sessionRetryAt, all => (sessionId ? all[sessionId] : undefined))
  const reconnecting = useStore($gatewayRetrying)

  return pickRoadblock(
    {
      approval,
      failed: items.some(item => item.type === 'background' && item.state === 'failed'),
      fallback: Boolean(state?.fallbackRoute),
      input: Boolean(state?.needsInput),
      reconnecting,
      retryAt
    },
    now
  )
}

/**
 * The background group's header: "<Session Name>: ~3m left", the current
 * task's ETA in this session. A roadblock (an approval, a question, a
 * reconnect, a retry) stops the countdown so the ETA moves later by the time
 * lost, and is named beside it. No basis for an estimate reads "running 2m";
 * a run past its usual length says so instead of counting below zero.
 */
export function SessionTaskEta({ items, sessionId, storedSessionId }: SessionTaskEtaProps) {
  const { t } = useI18n()
  const s = t.statusStack
  const [now, setNow] = useState(() => Date.now())
  const running = items.some(item => item.type === 'background' && item.state === 'running')
  const name = useSessionName(storedSessionId) || s.sessionUntitled
  const roadblock = useRoadblock(sessionId, items, now)
  // The clock belongs to this session's current run: a new set of processes starts a fresh one.
  const runIds = items
    .filter(item => item.type === 'background' && item.state === 'running')
    .map(item => item.id)
    .sort()
    .join(',')
  const pauseKey = `${storedSessionId ?? sessionId ?? ''}|${runIds}`

  useEffect(() => {
    if (!running) {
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
  }, [running])

  // A run that ended (or changed) takes its clock with it.
  useEffect(() => () => resetTaskPause(pauseKey), [pauseKey])

  const pausedMs = running ? advanceTaskPause(pauseKey, roadblockStalls(roadblock), now) : 0
  const eta = running ? backgroundEta(items, now, undefined, pausedMs) : null

  if (!eta) {
    return <span>{s.background(items.length)}</span>
  }

  const etaText =
    eta.kind === 'remaining'
      ? s.timeLeft(formatRemaining(eta.ms))
      : eta.kind === 'overdue'
        ? s.overdueFor(formatElapsed(eta.ms))
        : s.runningFor(formatElapsed(eta.ms))

  return (
    <span className="tabular-nums" data-roadblock={roadblock ?? undefined} data-slot="session-task-eta">
      {s.sessionEta(name, etaText)}
      {roadblock && (
        <span
          className={cn(
            'ml-1.5 text-[0.68rem]',
            roadblockStalls(roadblock) ? 'text-amber-500/90' : 'text-muted-foreground/70'
          )}
          data-slot="session-task-roadblock"
        >
          · {s.roadblock[roadblock]}
        </span>
      )}
    </span>
  )
}
