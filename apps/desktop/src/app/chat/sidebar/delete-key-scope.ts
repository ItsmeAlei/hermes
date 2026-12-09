import type { SessionInfo } from '@/hermes'
import { $pinnedSessionIds } from '@/store/layout'
import { $projectOwnerBySessionId, $projects, $projectTree } from '@/store/projects'
import { sessionPinId } from '@/store/session'

import { NO_PROJECT_ID, sessionBucketId } from './projects/workspace-groups'

/**
 * Whether the Delete key may delete this session. It only acts on the plain
 * Sessions list: a pinned session lives under Pinned and a session filed under
 * a real project lives under Projects, and neither is deleted from the
 * keyboard (the row menu's Delete still works there).
 */
export function deleteKeyReaches(session: SessionInfo): boolean {
  if ($pinnedSessionIds.get().includes(sessionPinId(session))) {
    return false
  }

  const projectId = sessionBucketId(session, $projects.get(), $projectOwnerBySessionId.get())

  if (projectId === null || projectId === NO_PROJECT_ID) {
    return true
  }

  return !$projectTree.get().some(node => node.id === projectId && !node.isNoProject)
}
