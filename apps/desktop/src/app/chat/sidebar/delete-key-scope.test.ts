import { afterEach, describe, expect, it } from 'vitest'

import type { SessionInfo } from '@/hermes'
import { $pinnedSessionIds } from '@/store/layout'
import { $projectSessionIds } from '@/store/project-sessions'

import { deleteKeyReaches } from './delete-key-scope'

const session = (id: string): SessionInfo => ({ id, started_at: 1, last_active: 1 }) as SessionInfo

afterEach(() => {
  $pinnedSessionIds.set([])
  $projectSessionIds.set([])
})

describe('deleteKeyReaches', () => {
  it('reaches a plain session in the Sessions list', () => {
    expect(deleteKeyReaches(session('s1'))).toBe(true)
  })

  it('skips a pinned session', () => {
    $pinnedSessionIds.set(['s1'])

    expect(deleteKeyReaches(session('s1'))).toBe(false)
  })

  it('skips a session in Projects', () => {
    $projectSessionIds.set(['s1'])

    expect(deleteKeyReaches(session('s1'))).toBe(false)
    expect(deleteKeyReaches(session('s2'))).toBe(true)
  })
})
