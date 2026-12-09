import type { SessionInfo } from '@/hermes'
import { $pinnedSessionIds } from '@/store/layout'
import { $projectSessionIds } from '@/store/project-sessions'
import { sessionPinId } from '@/store/session'

/**
 * Whether the Delete key may delete this session. It only acts on the plain
 * Sessions list: a session under Pinned or Projects is skipped (the row menu's
 * Delete still works there).
 */
export function deleteKeyReaches(session: SessionInfo): boolean {
  const ids = [session.id, sessionPinId(session)]
  const pinned = $pinnedSessionIds.get()
  const filed = $projectSessionIds.get()

  return !ids.some(id => pinned.includes(id) || filed.includes(id))
}
