// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import { dispatchNativeNotification } from '@/store/native-notifications'
import {
  $notificationHistory,
  $notificationHistorySeenAt,
  clearNotificationHistory
} from '@/store/notification-history'
import { dismissNotification, notify } from '@/store/notifications'

import { NotificationHistoryBell } from './notification-history-bell'

function renderBell() {
  return render(
    <I18nProvider configClient={null} initialLocale="en">
      <NotificationHistoryBell />
    </I18nProvider>
  )
}

beforeEach(() => {
  window.localStorage.clear()
  $notificationHistory.set([])
  $notificationHistorySeenAt.set(0)
})

afterEach(() => {
  cleanup()
  clearNotificationHistory()
  window.localStorage.clear()
  vi.restoreAllMocks()
})

describe('NotificationHistoryBell', () => {
  it('retains dismissed in-app and native notifications with timestamps and clears badge on open', () => {
    const toastId = notify({ kind: 'success', message: 'Settings saved cleanly', title: 'Saved' })
    dismissNotification(toastId)

    window.hermesDesktop = {
      ...window.hermesDesktop,
      notify: vi.fn(),
      notifySupported: vi.fn().mockResolvedValue(true)
    } as typeof window.hermesDesktop
    dispatchNativeNotification({ body: 'Turn completed in Main', global: true, kind: 'turnDone', title: 'Hermes' })

    renderBell()

    expect(screen.getByTestId('titlebar-notifications-badge').textContent).toBe('2')

    const bell = screen.getByTestId('titlebar-notifications-bell')

    fireEvent.click(bell)

    expect(screen.getByText('Settings saved cleanly')).toBeTruthy()
    expect(screen.getByText('Turn completed in Main')).toBeTruthy()
    const timestamps = screen.getByTestId('notification-history-list').querySelectorAll('time')

    expect(timestamps).toHaveLength(2)
    expect(timestamps[0]?.textContent?.trim()).not.toBe('')
    expect(timestamps[1]?.textContent?.trim()).not.toBe('')
    expect(screen.queryByTestId('titlebar-notifications-badge')).toBeNull()

    fireEvent.click(screen.getByTestId('notification-history-clear'))
    expect(screen.getByTestId('notification-history-empty')).toBeTruthy()
  })
})
