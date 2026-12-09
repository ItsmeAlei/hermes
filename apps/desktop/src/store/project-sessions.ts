import { connectionScopedAtom } from '@/lib/connection-scoped'
import { Codecs } from '@/lib/persisted'

const SIDEBAR_PROJECT_SESSIONS_STORAGE_KEY = 'hermes.desktop.projectSessions'

// The sidebar's Projects section: sessions the user dragged there, in their
// order. It works like Pinned (a list of session ids, nothing about folders),
// and is connection-scoped for the same reason pins are: the ids belong to one
// gateway's state.db, and windows on other gateways share this localStorage.
export const $projectSessionIds = connectionScopedAtom(
  SIDEBAR_PROJECT_SESSIONS_STORAGE_KEY,
  [] as string[],
  Codecs.stringArray,
  { includeProfile: false }
)

export function addProjectSession(sessionId: string) {
  const prev = $projectSessionIds.get()

  if (!prev.includes(sessionId)) {
    $projectSessionIds.set([...prev, sessionId])
  }
}

export function removeProjectSession(sessionId: string) {
  const prev = $projectSessionIds.get()

  if (prev.includes(sessionId)) {
    $projectSessionIds.set(prev.filter(id => id !== sessionId))
  }
}

// A drag reorders only the rows that resolve to a loaded session, so re-slot
// the ids it names into the places they held and leave the rest where they are
// (same rule as setPinnedSessionOrder).
export function setProjectSessionOrder(ids: string[]) {
  const prev = $projectSessionIds.get()
  const listed = new Set(prev)
  const moving = ids.filter(id => listed.has(id))

  if (!moving.length) {
    return
  }

  const movingSet = new Set(moving)
  const next = [...prev]
  let cursor = 0

  prev.forEach((id, index) => {
    if (movingSet.has(id)) {
      next[index] = moving[cursor++]
    }
  })

  if (next.some((id, index) => id !== prev[index])) {
    $projectSessionIds.set(next)
  }
}
