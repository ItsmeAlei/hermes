// Turns this window started (the user pressed send here), keyed by runtime session id.
//
// A completion notification for a session that is not on screen is only worth
// raising when the user asked for that turn from this app: a busy gateway
// (messaging, kanban, cron) streams turns for sessions nobody here is waiting on,
// and those must not toast. Leaf module so the submit path and
// `store/native-notifications` don't import each other.

// A turn that never reports an end (socket dropped, app slept) must not keep its
// mark forever; past this age the mark no longer counts and is pruned.
const OWN_TURN_TTL_MS = 6 * 60 * 60 * 1000

const startedAt = new Map<string, number>()

function prune(now: number): void {
  for (const [id, at] of startedAt) {
    if (now - at >= OWN_TURN_TTL_MS) {
      startedAt.delete(id)
    }
  }
}

/** Called right before this window sends `prompt.submit` for `sessionId`. */
export function markOwnTurn(sessionId: string): void {
  const now = Date.now()
  prune(now)
  startedAt.set(sessionId, now)
}

/** Whether this window started the turn now running in `sessionId`. Reads only. */
export function isOwnTurn(sessionId: null | string | undefined): boolean {
  if (!sessionId) {
    return false
  }

  const at = startedAt.get(sessionId)

  return at !== undefined && Date.now() - at < OWN_TURN_TTL_MS
}

/** Reads and clears the mark at the turn's end, so the next gateway-started turn in
 *  the same session is not mistaken for one of ours. */
export function takeOwnTurn(sessionId: null | string | undefined): boolean {
  const own = isOwnTurn(sessionId)

  if (sessionId) {
    startedAt.delete(sessionId)
  }

  return own
}

export function __resetOwnTurnsForTests(): void {
  startedAt.clear()
}
