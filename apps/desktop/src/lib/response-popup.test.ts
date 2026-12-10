import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetDoNotDisturbForTest, setDoNotDisturb } from '@/store/do-not-disturb'

import {
  appendResponsePopupDelta,
  beginResponsePopupTurn,
  completeResponsePopupTurn,
  resetResponsePopupState,
  sealResponsePopupInterim,
  setResponsePopupEnabled
} from './response-popup'

describe('response-popup renderer coordinator', () => {
  const showResponsePopup = vi.fn(() => Promise.resolve(true))
  const storage = new Map<string, string>()

  beforeEach(() => {
    vi.useFakeTimers()
    resetResponsePopupState()
    storage.clear()
    vi.stubGlobal('localStorage', {
      clear: () => storage.clear(),
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, String(value))
    })
    showResponsePopup.mockClear()
    const targetWindow = typeof window === 'undefined' ? ({} as Record<string, unknown>) : (window as unknown as Record<string, unknown>)
    if (typeof window === 'undefined') {
      vi.stubGlobal('window', targetWindow)
    }
    targetWindow.hermesDesktop = {
      ...((targetWindow.hermesDesktop as Record<string, unknown> | undefined) ?? {}),
      showResponsePopup
    }
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('streams active desktop answers to the floating popup immediately and on completion', () => {
    beginResponsePopupTurn('s1', { question: 'Why is the sky blue?', turnId: 't1' })
    expect(showResponsePopup).not.toHaveBeenCalled()

    appendResponsePopupDelta('s1', 'Rayleigh ')
    expect(showResponsePopup).toHaveBeenCalledTimes(1)
    expect(showResponsePopup).toHaveBeenLastCalledWith({
      question: 'Why is the sky blue?',
      sessionId: 's1',
      status: 'streaming',
      text: 'Rayleigh ',
      turnKey: 's1:t1:1'
    })

    appendResponsePopupDelta('s1', 'scattering.')
    expect(showResponsePopup).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(65)
    expect(showResponsePopup).toHaveBeenCalledTimes(2)
    expect(showResponsePopup).toHaveBeenLastCalledWith({
      question: 'Why is the sky blue?',
      sessionId: 's1',
      status: 'streaming',
      text: 'Rayleigh scattering.',
      turnKey: 's1:t1:1'
    })

    sealResponsePopupInterim('s1', 'Rayleigh scattering scatters shorter blue wavelengths.')
    expect(showResponsePopup).toHaveBeenCalledTimes(3)

    completeResponsePopupTurn('s1', {
      status: 'done',
      text: 'Rayleigh scattering scatters shorter blue wavelengths.'
    })
    expect(showResponsePopup).toHaveBeenCalledTimes(4)
    expect(showResponsePopup).toHaveBeenLastCalledWith({
      question: 'Why is the sky blue?',
      sessionId: 's1',
      status: 'done',
      text: 'Rayleigh scattering scatters shorter blue wavelengths.',
      turnKey: 's1:t1:1'
    })
  })

  it('ignores non-active / background sessions and honors disabled preference', () => {
    appendResponsePopupDelta('bg-session', 'ignored')
    completeResponsePopupTurn('bg-session', { status: 'done', text: 'ignored' })
    expect(showResponsePopup).not.toHaveBeenCalled()

    setResponsePopupEnabled(false)
    beginResponsePopupTurn('s2', { question: 'Hello', turnId: 't2' })
    appendResponsePopupDelta('s2', 'World')
    completeResponsePopupTurn('s2', { status: 'done', text: 'World' })
    expect(showResponsePopup).not.toHaveBeenCalled()

    setResponsePopupEnabled(true)
    setDoNotDisturb(true)
    beginResponsePopupTurn('s2-dnd', { question: 'Hello', turnId: 't2d' })
    appendResponsePopupDelta('s2-dnd', 'Suppressed')
    sealResponsePopupInterim('s2-dnd', 'Suppressed interim')
    completeResponsePopupTurn('s2-dnd', { status: 'done', text: 'Suppressed' })
    expect(showResponsePopup).not.toHaveBeenCalled()

    setDoNotDisturb(false)
    resetDoNotDisturbForTest()
  })

  it('surfaces error text with error status when a turn fails', () => {
    beginResponsePopupTurn('s3', { question: 'Run check', turnId: 't3' })
    completeResponsePopupTurn('s3', { status: 'error', error: 'Rate limit reached' })
    expect(showResponsePopup).toHaveBeenCalledTimes(1)
    expect(showResponsePopup).toHaveBeenLastCalledWith({
      question: 'Run check',
      sessionId: 's3',
      status: 'error',
      text: 'Rate limit reached',
      turnKey: 's3:t3:1'
    })
  })
})
