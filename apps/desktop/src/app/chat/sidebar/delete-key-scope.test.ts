import { afterEach, describe, expect, it } from 'vitest'

import type { SessionInfo } from '@/hermes'
import { $pinnedSessionIds } from '@/store/layout'
import { $projectTree } from '@/store/projects'

import { deleteKeyReaches } from './delete-key-scope'
import { NO_PROJECT_ID, type SidebarProjectTree } from './projects/workspace-groups'

const session = (id: string): SessionInfo => ({ id, started_at: 1, last_active: 1 }) as SessionInfo

const node = (id: string, sessionIds: string[], isNoProject = false): SidebarProjectTree => ({
  id,
  isNoProject,
  label: id,
  path: null,
  repos: [],
  sessionCount: sessionIds.length,
  sessionIds
})

afterEach(() => {
  $pinnedSessionIds.set([])
  $projectTree.set([])
})

describe('deleteKeyReaches', () => {
  it('reaches a plain session in the Sessions list', () => {
    $projectTree.set([node(NO_PROJECT_ID, ['s1'], true)])

    expect(deleteKeyReaches(session('s1'))).toBe(true)
  })

  it('skips a pinned session', () => {
    $pinnedSessionIds.set(['s1'])

    expect(deleteKeyReaches(session('s1'))).toBe(false)
  })

  it('skips a session filed under a project', () => {
    $projectTree.set([node('p_1', ['s1'])])

    expect(deleteKeyReaches(session('s1'))).toBe(false)
    expect(deleteKeyReaches(session('s2'))).toBe(true)
  })
})
