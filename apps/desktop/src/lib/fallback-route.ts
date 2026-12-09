/** The model a session is really running while a provider fallback stands in for its pick.
 *
 *  The gateway keeps reporting the session's OWN route (the pick) in `session.info` during a
 *  turn-scoped fallback, and announces the switch only as a `fallback` status line:
 *  `⚠️ Model fallback: <old> via <old provider> could not respond (<reason>); using <model> via
 *  <provider>.` (agent/chat_completion_helpers.py). Without reading that line the composer pill
 *  kept naming the failed pick while every reply came from the fallback. */
export interface FallbackRoute {
  model: string
  provider: string
  /** The pick the fallback stands in for, when the notice names it. */
  primaryModel?: string
}

const USING_MARKER = '; using '

/** Parse the route a fallback switch notice says it moved to, or null when the text names none. */
export function parseFallbackSwitchRoute(text: string): FallbackRoute | null {
  // The reason in parentheses quotes the provider's own error, so take the LAST marker.
  const at = text.lastIndexOf(USING_MARKER)

  if (at < 0) {
    return null
  }

  const match = /^(\S+) via (\S+?)\.?(?:\s|$)/.exec(text.slice(at + USING_MARKER.length))

  if (!match) {
    return null
  }

  const primary = /fallback:\s*(\S+) via /i.exec(text.slice(0, at))

  return {
    model: match[1],
    provider: match[2],
    ...(primary ? { primaryModel: primary[1] } : {})
  }
}

/** The gateway's recovery line after a turn-start restore of the picked model. */
export function isPrimaryRestoredStatus(text: string): boolean {
  return /primary model restored/i.test(text)
}
