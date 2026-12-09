// The open chat wears the selected band. Auto-compression rotates a chat's id
// (root -> continuation tip), so the open id can be the row's lineage root or an
// older link in its chain: the band must follow the conversation, not the id.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SessionInfo } from '@/hermes'

import { SidebarSessionsSection } from './sessions-section'

vi.mock('./session-row', () => ({
  SidebarSessionRow: ({ isSelected, session }: { isSelected: boolean; session: SessionInfo }) => (
    <div data-selected={isSelected ? 'true' : 'false'} data-testid={`row-${session.id}`} />
  )
}))

vi.mock('@/i18n', () => ({
  useI18n: () => ({
    t: {
      common: { cancel: 'Cancel' },
      desktop: {},
      sidebar: {
        dateDivider: {
          earlier: 'Earlier',
          earlierThisMonth: 'Earlier this month',
          lastMonth: 'Last month',
          lastWeek: 'Last week',
          older: 'Older',
          thisMonth: 'This month',
          thisWeek: 'This week',
          today: 'Today',
          yesterday: 'Yesterday'
        },
        nav: { 'new-session': 'New session' },
        noSessions: 'No sessions yet'
      }
    }
  })
}))

afterEach(cleanup)

const row = (id: string, extra: Partial<SessionInfo> = {}) =>
  ({ id, last_active: 1, message_count: 1, started_at: 1, title: id, ...extra }) as SessionInfo

const compressed = row('tip-2', { _lineage_ids: ['root-1', 'mid-1', 'tip-2'], _lineage_root_id: 'root-1' })
const other = row('other-1')

function renderWithActive(activeSessionId: string | null) {
  const noop = vi.fn()

  render(
    <SidebarSessionsSection
      activeSessionId={activeSessionId}
      emptyState={null}
      label="Search"
      onArchiveSession={noop}
      onDeleteSession={noop}
      onResumeSession={noop}
      onToggle={noop}
      onTogglePin={noop}
      onToggleUnread={noop}
      open
      pinned={false}
      sessions={[compressed, other]}
    />
  )
}

describe('SidebarSessionsSection selected row', () => {
  it.each(['tip-2', 'root-1', 'mid-1'])('highlights the open chat when it is open as %s', openId => {
    renderWithActive(openId)

    expect(screen.getByTestId('row-tip-2').dataset.selected).toBe('true')
    expect(screen.getByTestId('row-other-1').dataset.selected).toBe('false')
  })

  it('highlights nothing outside a chat', () => {
    renderWithActive(null)

    expect(screen.getByTestId('row-tip-2').dataset.selected).toBe('false')
    expect(screen.getByTestId('row-other-1').dataset.selected).toBe('false')
  })
})
