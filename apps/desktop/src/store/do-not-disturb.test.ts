// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  $doNotDisturb,
  isDoNotDisturbEnabled,
  resetDoNotDisturbForTest,
  setDoNotDisturb,
  toggleDoNotDisturb
} from './do-not-disturb'
import { dispatchNativeNotification } from './native-notifications'
import { $notificationHistory, clearNotificationHistory } from './notification-history'

describe('do-not-disturb store & popup suppression', () => {
  const notifySpy = vi.fn().mockResolvedValue(true)
  const closeResponsePopupSpy = vi.fn().mockResolvedValue(true)

  beforeEach(() => {
    window.localStorage.clear()
    resetDoNotDisturbForTest()
    clearNotificationHistory()
    notifySpy.mockClear()
    closeResponsePopupSpy.mockClear()
    window.hermesDesktop = {
      ...window.hermesDesktop,
      closeResponsePopup: closeResponsePopupSpy,
      notify: notifySpy,
      notifySupported: vi.fn().mockResolvedValue(true)
    } as typeof window.hermesDesktop
  })

  afterEach(() => {
    resetDoNotDisturbForTest()
    clearNotificationHistory()
    window.localStorage.clear()
  })

  it('persists Do Not Disturb state and closes response popups when enabled', () => {
    expect(isDoNotDisturbEnabled()).toBe(false)
    expect(toggleDoNotDisturb()).toBe(true)
    expect($doNotDisturb.get()).toBe(true)
    expect(window.localStorage.getItem('hermes:do-not-disturb.v1')).toBe('true')
    expect(closeResponsePopupSpy).toHaveBeenCalledTimes(1)

    expect(toggleDoNotDisturb()).toBe(false)
    expect($doNotDisturb.get()).toBe(false)
    expect(window.localStorage.getItem('hermes:do-not-disturb.v1')).toBe('false')
  })

  it('suppresses OS/corner popups during DND while still recording notification history', () => {
    setDoNotDisturb(true)
    const sent = dispatchNativeNotification({
      body: 'Reply finished quietly',
      global: true,
      kind: 'turnDone',
      title: 'Hermes'
    })

    expect(sent).toBe(false)
    expect(notifySpy).not.toHaveBeenCalled()
    expect($notificationHistory.get().some(item => item.message === 'Reply finished quietly')).toBe(true)

    setDoNotDisturb(false)
    const sentAfter = dispatchNativeNotification({
      body: 'Reply pops again',
      global: true,
      kind: 'turnDone',
      tag: 'after-dnd',
      title: 'Hermes'
    })

    expect(sentAfter).toBe(true)
    expect(notifySpy).toHaveBeenCalledTimes(1)
  })
})
