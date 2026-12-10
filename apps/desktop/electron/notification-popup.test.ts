import { expect, it, vi } from 'vitest'

const { createdWindows, primaryWorkArea, MockBrowserWindow } = vi.hoisted(() => {
  type Handler = (...args: unknown[]) => void

  class SimpleEmitter {
    private handlers = new Map<string | symbol, Handler[]>()

    on(event: string | symbol, fn: Handler) {
      const list = this.handlers.get(event) ?? []
      list.push(fn)
      this.handlers.set(event, list)
      return this
    }

    once(event: string | symbol, fn: Handler) {
      const wrapped: Handler = (...args) => {
        const list = this.handlers.get(event) ?? []
        this.handlers.set(
          event,
          list.filter(item => item !== wrapped)
        )
        fn(...args)
      }
      return this.on(event, wrapped)
    }

    emit(event: string | symbol, ...args: unknown[]) {
      const list = [...(this.handlers.get(event) ?? [])]
      for (const fn of list) {
        fn(...args)
      }
      return list.length > 0
    }
  }

  const created: Array<{
    bounds: { height: number; width: number; x: number; y: number }
    destroyed: boolean
    emit: (event: string | symbol, ...args: unknown[]) => boolean
    options: Record<string, unknown>
    setBounds: ReturnType<typeof vi.fn>
    webContents: SimpleEmitter & {
      executeJavaScript: ReturnType<typeof vi.fn>
      setWindowOpenHandler: ReturnType<typeof vi.fn>
    }
  }> = []
  const area = { height: 1040, width: 1920, x: 0, y: 0 }

  class MockWC extends SimpleEmitter {
    executeJavaScript = vi.fn(() => Promise.resolve(undefined))
    setWindowOpenHandler = vi.fn()
  }

  class MockBW extends SimpleEmitter {
    bounds: { height: number; width: number; x: number; y: number }
    destroyed = false
    options: Record<string, unknown>
    setBounds = vi.fn((next: { height: number; width: number; x: number; y: number }) => {
      this.bounds = { ...next }
    })
    setAlwaysOnTop = vi.fn()
    setVisibleOnAllWorkspaces = vi.fn()
    showInactive = vi.fn()
    webContents = new MockWC()

    constructor(options: Record<string, unknown>) {
      super()
      this.options = options
      this.bounds = {
        height: Number(options.height ?? 108),
        width: Number(options.width ?? 360),
        x: Number(options.x ?? 0),
        y: Number(options.y ?? 0)
      }
      created.push(this)
    }

    getBounds() {
      return { ...this.bounds }
    }

    isDestroyed() {
      return this.destroyed
    }

    destroy() {
      if (this.destroyed) {
        return
      }
      this.destroyed = true
      this.emit('closed')
    }

    loadURL() {
      this.emit('ready-to-show')
      return Promise.resolve()
    }
  }

  return {
    MockBrowserWindow: MockBW,
    createdWindows: created,
    primaryWorkArea: area
  }
})

vi.mock('electron', () => ({
  BrowserWindow: MockBrowserWindow,
  screen: {
    getPrimaryDisplay: () => ({ workArea: primaryWorkArea })
  }
}))

import { createPopupNotifier, POPUP_HEIGHT, POPUP_MARGIN, POPUP_WIDTH, popupBounds, popupHtml } from './notification-popup'

const area = { x: 0, y: 0, width: 1920, height: 1040 }

it('anchors the first popup to the bottom-right of the work area and stacks the rest upward', () => {
  const first = popupBounds(area, 0)
  const second = popupBounds(area, 1)

  expect(first).toEqual({
    x: 1920 - POPUP_WIDTH - POPUP_MARGIN,
    y: 1040 - POPUP_MARGIN - POPUP_HEIGHT,
    width: POPUP_WIDTH,
    height: POPUP_HEIGHT
  })
  expect(second.x).toBe(first.x)
  expect(second.y + second.height).toBeLessThan(first.y)
})

it('escapes chat titles so they cannot inject markup into the popup page', () => {
  const html = popupHtml({ title: '<img src=x onerror=alert(1)>', body: 'a & b' })

  expect(html).not.toContain('<img src=x')
  expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  expect(html).toContain('a &amp; b')
  expect(html).toContain('-webkit-app-region:drag')
  expect(html).toContain('-webkit-app-region:no-drag')
  expect(html).toContain('window.__hermesNotifyPin')
})

it('plays its chime only when not silent', () => {
  expect(popupHtml({ title: 'Done' })).toContain('AudioContext')
  expect(popupHtml({ title: 'Done', silent: true })).not.toContain('AudioContext')
})

it('creates a movable popup window and pins it when dragged away', () => {
  createdWindows.length = 0
  const notifier = createPopupNotifier({ getIconPath: () => undefined })

  expect(notifier.show({ title: 'Done — Telebot', body: 'Message complete.' }, vi.fn())).toBe(true)
  expect(createdWindows).toHaveLength(1)

  const win = createdWindows[0]

  expect(win.options.movable).toBe(true)
  win.bounds = { ...win.bounds, x: win.bounds.x - 120, y: win.bounds.y - 80 }
  win.emit('move')

  expect(win.webContents.executeJavaScript).toHaveBeenCalledWith(
    'window.__hermesNotifyPin && window.__hermesNotifyPin()',
    true
  )

  notifier.dispose()
})
