/**
 * Coordinates Hermes Desktop's per-session draggable floating response popup
 * windows so answers appear in the top-right corner as streaming starts and stay
 * open for each session until that session is closed or dismissed.
 */

import { isDoNotDisturbEnabled } from '@/store/do-not-disturb'

const ENABLED_STORAGE_KEY = 'hermes:response-popup-enabled'
const STREAM_FLUSH_MS = 60

interface ActivePopupTurn {
  turnKey: string
  sessionId: string
  sessionTitle?: string
  question?: string
  text: string
  shown: boolean
  timer: ReturnType<typeof setTimeout> | null
}

const activeTurns = new Map<string, ActivePopupTurn>()
const preservedPopupSessions = new Set<string>()
let turnSequence = 0

export function isResponsePopupEnabled(): boolean {
  if (isDoNotDisturbEnabled()) {
    return false
  }

  try {
    if (typeof localStorage === 'undefined') {
      return true
    }

    return localStorage.getItem(ENABLED_STORAGE_KEY) !== 'false'
  } catch {
    return true
  }
}

export function setResponsePopupEnabled(enabled: boolean): void {
  try {
    if (typeof localStorage === 'undefined') {
      return
    }

    localStorage.setItem(ENABLED_STORAGE_KEY, enabled ? 'true' : 'false')
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

function getBridge() {
  if (typeof window === 'undefined') {
    return undefined
  }

  return window.hermesDesktop?.showResponsePopup
}

function clearTurnTimer(turn: ActivePopupTurn): void {
  if (turn.timer !== null) {
    clearTimeout(turn.timer)
    turn.timer = null
  }
}

function flushTurn(turn: ActivePopupTurn, status: 'done' | 'error' | 'streaming'): void {
  clearTurnTimer(turn)
  const showPopup = getBridge()

  if (!showPopup) {
    return
  }

  void showPopup({
    turnKey: turn.turnKey,
    sessionId: turn.sessionId,
    ...(turn.sessionTitle ? { sessionTitle: turn.sessionTitle } : {}),
    ...(turn.question ? { question: turn.question } : {}),
    text: turn.text,
    status
  }).catch(() => {})
}

export function beginResponsePopupTurn(
  sessionId: string,
  options?: { question?: string; sessionTitle?: string; turnId?: string }
): void {
  if (!sessionId || !isResponsePopupEnabled() || !getBridge()) {
    return
  }

  const existing = activeTurns.get(sessionId)

  if (existing) {
    clearTurnTimer(existing)
  }

  turnSequence += 1
  const suffix = options?.turnId ? `${options.turnId}:${turnSequence}` : String(turnSequence)
  const question = options?.question?.trim()
  const sessionTitle = options?.sessionTitle?.trim()

  activeTurns.set(sessionId, {
    turnKey: `${sessionId}:${suffix}`,
    sessionId,
    ...(sessionTitle ? { sessionTitle: sessionTitle.slice(0, 80) } : {}),
    ...(question ? { question: question.slice(0, 240) } : {}),
    text: '',
    shown: false,
    timer: null
  })
}

export function appendResponsePopupDelta(sessionId: string, delta: string): void {
  const turn = activeTurns.get(sessionId)

  if (!turn || !delta || !isResponsePopupEnabled()) {
    return
  }

  turn.text += delta

  if (!turn.text.trim()) {
    return
  }

  if (!turn.shown) {
    turn.shown = true
    flushTurn(turn, 'streaming')

    return
  }

  if (turn.timer === null) {
    turn.timer = setTimeout(() => {
      turn.timer = null

      if (activeTurns.get(sessionId) === turn) {
        flushTurn(turn, 'streaming')
      }
    }, STREAM_FLUSH_MS)
  }
}

export function sealResponsePopupInterim(sessionId: string, text: string): void {
  const turn = activeTurns.get(sessionId)

  if (!turn || !isResponsePopupEnabled()) {
    return
  }

  const trimmed = text.trim()

  if (!trimmed) {
    return
  }

  if (trimmed.length >= turn.text.trim().length) {
    turn.text = trimmed
  }

  turn.shown = true
  flushTurn(turn, 'streaming')
}

export function completeResponsePopupTurn(
  sessionId: string,
  options?: { error?: string; status?: 'done' | 'error'; text?: string }
): void {
  const turn = activeTurns.get(sessionId)

  if (!turn) {
    return
  }

  clearTurnTimer(turn)
  activeTurns.delete(sessionId)

  if (!isResponsePopupEnabled()) {
    return
  }

  const status = options?.status === 'error' ? 'error' : 'done'
  const candidate =
    status === 'error'
      ? options?.text?.trim() || options?.error?.trim() || turn.text.trim()
      : options?.text?.trim() || turn.text.trim()

  if (!candidate) {
    return
  }

  turn.text = candidate
  turn.shown = true
  flushTurn(turn, status)
}

/** Keep a session's popup alive across a tile→main workspace promotion. */
export function preserveResponsePopupForSession(sessionId: null | string | undefined): void {
  const id = sessionId?.trim()

  if (id) {
    preservedPopupSessions.add(id)
  }
}

/** Consume a one-shot preservation flag during tile closing; returns true if preserved. */
export function consumePreservedResponsePopup(sessionId: null | string | undefined): boolean {
  const id = sessionId?.trim()

  if (!id || !preservedPopupSessions.has(id)) {
    return false
  }

  preservedPopupSessions.delete(id)

  return true
}

/** Close the response popup associated with a session when that session closes. */
export function closeResponsePopupForSession(sessionId: null | string | undefined): void {
  const id = sessionId?.trim()

  if (!id) {
    return
  }

  preservedPopupSessions.delete(id)

  const turn = activeTurns.get(id)

  if (turn) {
    clearTurnTimer(turn)
    activeTurns.delete(id)
  }

  if (typeof window !== 'undefined') {
    void window.hermesDesktop?.closeResponsePopupForSession?.(id)?.catch(() => {})
  }
}

/** Close every open response popup window (e.g. on gateway reset or Do Not Disturb). */
export function closeAllResponsePopups(): void {
  for (const turn of activeTurns.values()) {
    clearTurnTimer(turn)
  }

  activeTurns.clear()
  preservedPopupSessions.clear()

  if (typeof window !== 'undefined') {
    void window.hermesDesktop?.closeResponsePopup?.()?.catch(() => {})
  }
}

export function resetResponsePopupState(): void {
  for (const turn of activeTurns.values()) {
    clearTurnTimer(turn)
  }

  activeTurns.clear()
  preservedPopupSessions.clear()
  turnSequence = 0
}
