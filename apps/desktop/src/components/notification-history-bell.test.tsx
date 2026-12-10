// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n'
import { $doNotDisturb, resetDoNotDisturbForTest } from '@/store/do-not-disturb'
import { dispatchNativeNotification } from '@/store/native-notifications'
import {
  $notificationHistory,
  $notificationHistorySeenAt,
  clearNotificationHistory
} from '@/store/notification-history'
import { dismissNotification, notify } from '@/store/notifications'

import { DoNotDisturbButton, NotificationHistoryBell } from './notification-history-bell'

function renderBell() {
  return render(
    <I18nProvider configClient={null} initialLocale="en">
      <DoNotDisturbButton />
      <NotificationHistoryBell />
    </I18nProvider>
  )
}

beforeEach(() => {
  window.localStorage.clear()
  resetDoNotDisturbForTest()
  $notificationHistory.set([])
  $notificationHistorySeenAt.set(0)
})

afterEach(() => {
  cleanup()
  resetDoNotDisturbForTest()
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

  it('toggles Do Not Disturb next to the bell and closes open response popups', () => {
    const closeResponsePopup = vi.fn().mockResolvedValue(true)

    window.hermesDesktop = {
      ...window.hermesDesktop,
      closeResponsePopup
    } as typeof window.hermesDesktop

    renderBell()

    const dndBtn = screen.getByTestId('titlebar-dnd-toggle')

    expect(dndBtn.getAttribute('aria-pressed')).toBe('false')
    expect($doNotDisturb.get()).toBe(false)

    fireEvent.click(dndBtn)
    expect(dndBtn.getAttribute('aria-pressed')).toBe('true')
    expect($doNotDisturb.get()).toBe(true)
    expect(window.localStorage.getItem('hermes:do-not-disturb.v1')).toBe('true')
    expect(closeResponsePopup).toHaveBeenCalledTimes(1)

    fireEvent.click(dndBtn)
    expect(dndBtn.getAttribute('aria-pressed')).toBe('false')
    expect($doNotDisturb.get()).toBe(false)
    expect(window.localStorage.getItem('hermes:do-not-disturb.v1')).toBe('false')
  })
})
