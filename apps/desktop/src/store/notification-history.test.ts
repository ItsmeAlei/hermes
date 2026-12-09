// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  $notificationHistory,
  $notificationHistorySeenAt,
  $unreadNotificationHistoryCount,
  clearNotificationHistory,
  formatNotificationFullTimestamp,
  formatNotificationTimestamp,
  markNotificationHistorySeen,
  MAX_NOTIFICATION_HISTORY,
  recordNotificationHistory,
  removeNotificationHistoryEntry
} from './notification-history'

beforeEach(() => {
  window.localStorage.clear()
  $notificationHistory.set([])
  $notificationHistorySeenAt.set(0)
})

afterEach(() => {
  window.localStorage.clear()
})

describe('notification history store', () => {
  it('records newest-first entries, deduplicates by id, and caps at 100 entries', () => {
    recordNotificationHistory({ createdAt: 1000, id: 'a', kind: 'info', message: 'First', source: 'in-app' })
    recordNotificationHistory({ createdAt: 2000, id: 'b', kind: 'success', message: 'Second', source: 'native' })
    recordNotificationHistory({ createdAt: 3000, id: 'a', kind: 'warning', message: 'First updated', source: 'in-app' })

    expect($notificationHistory.get().map(item => [item.id, item.message])).toEqual([
      ['a', 'First updated'],
      ['b', 'Second']
    ])

    for (let i = 0; i < MAX_NOTIFICATION_HISTORY + 15; i += 1) {
      recordNotificationHistory({ createdAt: 4000 + i, id: `bulk-${i}`, kind: 'info', message: `Msg ${i}`, source: 'in-app' })
    }

    expect($notificationHistory.get()).toHaveLength(MAX_NOTIFICATION_HISTORY)
    expect($notificationHistory.get()[0]?.id).toBe(`bulk-${MAX_NOTIFICATION_HISTORY + 14}`)
  })

  it('tracks unread count and advances seenAt reliably', () => {
    recordNotificationHistory({ createdAt: 1000, id: 'n1', kind: 'info', message: 'One', source: 'in-app' })
    recordNotificationHistory({ createdAt: 2000, id: 'n2', kind: 'error', message: 'Two', source: 'native' })
    expect($unreadNotificationHistoryCount.get()).toBe(2)

    markNotificationHistorySeen(1500)
    expect($unreadNotificationHistoryCount.get()).toBe(0)

    recordNotificationHistory({ createdAt: $notificationHistorySeenAt.get() + 50, id: 'n3', kind: 'info', message: 'Three', source: 'in-app' })
    expect($unreadNotificationHistoryCount.get()).toBe(1)

    removeNotificationHistoryEntry('n3')
    expect($unreadNotificationHistoryCount.get()).toBe(0)

    clearNotificationHistory()
    expect($notificationHistory.get()).toEqual([])
  })

  it('formats same-day, same-year, and prior-year timestamps legibly', () => {
    const now = new Date(2026, 11, 9, 15, 30, 0).getTime()
    const earlierToday = new Date(2026, 11, 9, 9, 5, 0).getTime()
    const yesterday = new Date(2026, 11, 8, 9, 5, 0).getTime()
    const lastYear = new Date(2025, 4, 2, 14, 15, 0).getTime()

    const todayStr = formatNotificationTimestamp(earlierToday, now, 'en-US')
    const yesterdayStr = formatNotificationTimestamp(yesterday, now, 'en-US')
    const lastYearStr = formatNotificationTimestamp(lastYear, now, 'en-US')

    expect(todayStr).toMatch(/9:05/)
    expect(yesterdayStr).toMatch(/Dec\s+8/)
    expect(lastYearStr).toMatch(/2025/)
    expect(formatNotificationFullTimestamp(earlierToday, 'en-US')).toMatch(/2026/)
  })
})
