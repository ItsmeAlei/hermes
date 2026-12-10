import { JSDOM } from 'jsdom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { createdWindows, clipboardWriteText, cursorPoint, primaryWorkArea, MockBrowserWindow } = vi.hoisted(() => {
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
    alwaysOnTop: Array<[boolean, string?]>
    bounds: { height: number; width: number; x: number; y: number }
    closedCount: number
    destroyed: boolean
    emit: (event: string | symbol, ...args: unknown[]) => boolean
    isDestroyed: () => boolean
    options: Record<string, unknown>
    shownInactive: number
    webContents: SimpleEmitter & {
      executedScripts: string[]
      loadedUrls: string[]
      executeJavaScript: ReturnType<typeof vi.fn>
      setWindowOpenHandler: ReturnType<typeof vi.fn>
    }
  }> = []
  const writeText = vi.fn()
  const area = { x: 0, y: 0, width: 1920, height: 1040 }

  class MockWC extends SimpleEmitter {
    executedScripts: string[] = []
    loadedUrls: string[] = []
    executeJavaScript = vi.fn((script: string) => {
      this.executedScripts.push(script)
      return Promise.resolve(undefined)
    })
    setWindowOpenHandler = vi.fn()
  }

  class MockBW extends SimpleEmitter {
    bounds: { height: number; width: number; x: number; y: number }
    destroyed = false
    alwaysOnTop: Array<[boolean, string?]> = []
    shownInactive = 0
    closedCount = 0
    options: Record<string, unknown>
    webContents = new MockWC()

    constructor(options: Record<string, unknown>) {
      super()
      this.options = options
      this.bounds = {
        x: Number(options.x ?? 0),
        y: Number(options.y ?? 0),
        width: Number(options.width ?? 400),
        height: Number(options.height ?? 300)
      }
      created.push(this)
    }

    getBounds() {
      return { ...this.bounds }
    }

    setBounds(next: { height: number; width: number; x: number; y: number }) {
      this.bounds = { ...next }
      this.emit('move')
    }

    isDestroyed() {
      return this.destroyed
    }

    setAlwaysOnTop(flag: boolean, level?: string) {
      this.alwaysOnTop.push([flag, level])
    }

    setVisibleOnAllWorkspaces = vi.fn()

    showInactive() {
      this.shownInactive += 1
    }

    show() {
      this.shownInactive += 1
    }

    close() {
      if (this.destroyed) {
        return
      }
      this.closedCount += 1
      this.destroyed = true
      this.emit('closed')
    }

    destroy() {
      if (this.destroyed) {
        return
      }
      this.destroyed = true
      this.emit('closed')
    }

    loadURL(url: string) {
      this.webContents.loadedUrls.push(url)
      this.webContents.emit('did-finish-load')
      return Promise.resolve()
    }
  }

  return {
    createdWindows: created,
    clipboardWriteText: writeText,
    cursorPoint: { x: 0, y: 0 },
    primaryWorkArea: area,
    MockBrowserWindow: MockBW
  }
})

vi.mock('electron', () => ({
  BrowserWindow: MockBrowserWindow,
  clipboard: {
    writeText: clipboardWriteText
  },
  screen: {
    getDisplayMatching: () => ({ workArea: primaryWorkArea }),
    getPrimaryDisplay: () => ({ workArea: primaryWorkArea }),
    getCursorScreenPoint: () => ({ ...cursorPoint })
  }
}))

import {
  createResponsePopupManager,
  RESPONSE_POPUP_HEIGHT,
  RESPONSE_POPUP_MARGIN,
  RESPONSE_POPUP_TOP_OFFSET,
  RESPONSE_POPUP_WIDTH,
  responsePopupBounds,
  responsePopupHtml
} from './response-popup'

beforeEach(() => {
  createdWindows.length = 0
  clipboardWriteText.mockReset()
})

describe('responsePopupBounds', () => {
  it('anchors in the top-right corner of the Hermes main window', () => {
    const mainBounds = { x: 100, y: 80, width: 1200, height: 800 }
    expect(responsePopupBounds(mainBounds, primaryWorkArea, 0)).toEqual({
      x: 100 + 1200 - RESPONSE_POPUP_WIDTH - RESPONSE_POPUP_MARGIN,
      y: 80 + RESPONSE_POPUP_TOP_OFFSET,
      width: RESPONSE_POPUP_WIDTH,
      height: RESPONSE_POPUP_HEIGHT
    })
  })

  it('clamps to display workArea if main window extends off-screen', () => {
    const mainBounds = { x: 1400, y: -40, width: 1200, height: 800 }
    const bounds = responsePopupBounds(mainBounds, primaryWorkArea, 0)
    expect(bounds.x).toBe(primaryWorkArea.width - RESPONSE_POPUP_WIDTH - 8)
    expect(bounds.y).toBe(primaryWorkArea.y + 8)
  })

  it('falls back to primary workArea top-right when main window is absent', () => {
    expect(responsePopupBounds(null, primaryWorkArea, 0)).toEqual({
      x: primaryWorkArea.width - RESPONSE_POPUP_WIDTH - RESPONSE_POPUP_MARGIN,
      y: primaryWorkArea.y + RESPONSE_POPUP_MARGIN,
      width: RESPONSE_POPUP_WIDTH,
      height: RESPONSE_POPUP_HEIGHT
    })
  })
})

describe('responsePopupHtml', () => {
  it('renders a draggable header, strict CSP, and executable markdown renderer', () => {
    const html = responsePopupHtml()
    expect(html).toContain("default-src 'none'")
    expect(html).not.toContain('-webkit-app-region:drag')
    expect(html).toContain('hermes-response-popup:drag-start')
    expect(html).toContain('-webkit-app-region:no-drag')
    expect(html).toContain('window.__hermesResponseUpdate')
    expect(html).toContain('hermes-response-popup:copy')
    expect(html).toContain('hermes-response-popup:close')

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
    expect(scriptMatch).not.toBeNull()
    const dom = new JSDOM(html)
    const fakeDoc = {
      getElementById: (id: string) => dom.window.document.getElementById(id)
    }
    const fakeWin: Record<string, unknown> = {}
    const fn = new Function('document', 'window', 'location', scriptMatch![1])
    fn(fakeDoc, fakeWin, { href: '' })
    const updater = fakeWin.__hermesResponseUpdate as (p: Record<string, unknown>) => void
    expect(typeof updater).toBe('function')
    updater({
      sessionTitle: 'OSINT Audit',
      question: '<img src=x>',
      text: '**Hi** <script>bad()</script>\n\n```js\nconst x = 1\n```\n- item',
      status: 'done'
    })
    expect(dom.window.document.getElementById('title')!.textContent).toBe('Hermes · OSINT Audit')
    const bodyHtml = dom.window.document.getElementById('body')!.innerHTML
    expect(bodyHtml).toContain('<strong>Hi</strong>')
    expect(bodyHtml).toContain('&lt;script&gt;bad()&lt;/script&gt;')
    expect(bodyHtml).toContain('<pre><code>const x = 1</code></pre>')
    expect(bodyHtml).toContain('<li>item</li>')
    expect(dom.window.document.getElementById('question')!.innerHTML).toContain('&lt;img src=x&gt;')
  })
})

describe('createResponsePopupManager', () => {
  it('spawns a movable, resizable popup at the top-right of Hermes and streams updates', () => {
    const mainWin = {
      isDestroyed: () => false,
      isMinimized: () => false,
      isVisible: () => true,
      getBounds: () => ({ x: 200, y: 100, width: 1100, height: 750 })
    }
    const focusWindow = vi.fn()
    const manager = createResponsePopupManager({
      getMainWindow: () => mainWin as never,
      focusWindow
    })

    expect(
      manager.showOrUpdate({
        turnKey: 's1:t1',
        sessionId: 's1',
        question: 'What time is it?',
        text: 'Hello',
        status: 'streaming'
      })
    ).toBe(true)

    expect(createdWindows).toHaveLength(1)
    const popup = createdWindows[0]
    expect(popup.options.movable).toBe(true)
    expect(popup.options.resizable).toBe(true)
    expect(popup.options.frame).toBe(false)
    expect(popup.shownInactive).toBe(1)
    expect(popup.bounds).toEqual({
      x: 200 + 1100 - RESPONSE_POPUP_WIDTH - RESPONSE_POPUP_MARGIN,
      y: 100 + RESPONSE_POPUP_TOP_OFFSET,
      width: RESPONSE_POPUP_WIDTH,
      height: RESPONSE_POPUP_HEIGHT
    })

    expect(
      manager.showOrUpdate({
        turnKey: 's1:t1',
        sessionId: 's1',
        question: 'What time is it?',
        text: 'Hello world',
        status: 'done'
      })
    ).toBe(true)
    expect(createdWindows).toHaveLength(1)
    expect(popup.webContents.executedScripts.at(-2)).toContain('Hello world')

    manager.dispose()
    expect(popup.isDestroyed()).toBe(true)
  })

  it('spawns one independent popup per session, reuses each session popup across turns, and closes only on session close', () => {
    const mainWin = {
      isDestroyed: () => false,
      isMinimized: () => false,
      isVisible: () => true,
      getBounds: () => ({ x: 100, y: 50, width: 1200, height: 800 })
    }
    const manager = createResponsePopupManager({
      getMainWindow: () => mainWin as never,
      focusWindow: vi.fn()
    })

    manager.showOrUpdate({
      turnKey: 's1:t1',
      sessionId: 's1',
      sessionTitle: 'Session One',
      text: 'First answer',
      status: 'streaming'
    })
    expect(createdWindows).toHaveLength(1)
    const popup1 = createdWindows[0]

    popup1.bounds = { x: 1450, y: 400, width: 400, height: 300 }
    popup1.emit('move')

    // Different session spawns its own independent cascaded popup without touching s1.
    manager.showOrUpdate({
      turnKey: 's2:t1',
      sessionId: 's2',
      sessionTitle: 'Session Two',
      text: 'Second session answer',
      status: 'streaming'
    })
    expect(createdWindows).toHaveLength(2)
    const popup2 = createdWindows[1]
    expect(popup1.isDestroyed()).toBe(false)
    expect(popup1.bounds).toEqual({ x: 1450, y: 400, width: 400, height: 300 })
    expect(popup1.webContents.executedScripts.at(-2)).toContain('First answer')
    expect(popup2.webContents.executedScripts.at(-2)).toContain('Second session answer')

    // A new turn in session s1 reuses s1's popup at its dragged position and retires s1:t1.
    manager.showOrUpdate({
      turnKey: 's1:t2',
      sessionId: 's1',
      sessionTitle: 'Session One',
      text: 'First session turn 2',
      status: 'done'
    })
    expect(createdWindows).toHaveLength(2)
    expect(popup1.bounds).toEqual({ x: 1450, y: 400, width: 400, height: 300 })
    expect(popup1.webContents.executedScripts.at(-2)).toContain('First session turn 2')

    // A late delta for retired turn s1:t1 is ignored cleanly.
    expect(manager.showOrUpdate({ turnKey: 's1:t1', sessionId: 's1', text: 'First late', status: 'done' })).toBe(false)
    expect(popup1.webContents.executedScripts.at(-2)).toContain('First session turn 2')

    // Closing session s1 closes only s1's popup; s2 remains open and unaffected.
    manager.closeSession('s1')
    expect(popup1.isDestroyed()).toBe(true)
    expect(popup2.isDestroyed()).toBe(false)

    // Late stream deltas for closed s1 turn s1:t2 cannot re-open the popup.
    expect(manager.showOrUpdate({ turnKey: 's1:t2', sessionId: 's1', text: 'Late after close', status: 'done' })).toBe(
      false
    )
    expect(createdWindows).toHaveLength(2)

    // Global close() (e.g. DND) closes remaining open session popups.
    manager.close()
    expect(popup2.isDestroyed()).toBe(true)

    manager.dispose()
  })

  it('handles copy, pin toggle, focus, and dismiss without re-opening the dismissed turn', () => {
    const mainWin = {
      isDestroyed: () => false,
      isMinimized: () => false,
      isVisible: () => true,
      getBounds: () => ({ x: 100, y: 50, width: 1200, height: 800 })
    }
    const focusWindow = vi.fn()
    const manager = createResponsePopupManager({
      getMainWindow: () => mainWin as never,
      focusWindow
    })

    manager.showOrUpdate({ turnKey: 's1:t1', sessionId: 's1', text: 'Copied reply', status: 'streaming' })
    const popup = createdWindows[0]

    const nav = (url: string) => {
      const preventDefault = vi.fn()
      popup.webContents.emit('will-navigate', { preventDefault }, url)
      expect(preventDefault).toHaveBeenCalledTimes(1)
    }

    nav('hermes-response-popup:copy')
    expect(clipboardWriteText).toHaveBeenCalledWith('Copied reply')

    nav('hermes-response-popup:toggle-pin')
    expect(popup.alwaysOnTop.at(-1)).toEqual([false, 'normal'])

    nav('hermes-response-popup:focus')
    expect(focusWindow).toHaveBeenCalledWith(mainWin)

    nav('hermes-response-popup:close')
    expect(popup.isDestroyed()).toBe(true)

    expect(
      manager.showOrUpdate({ turnKey: 's1:t1', sessionId: 's1', text: 'Copied reply more', status: 'done' })
    ).toBe(false)
    expect(createdWindows).toHaveLength(1)
  })

  it('drags the popup with the cursor between drag-start and drag-end', () => {
    vi.useFakeTimers()
    try {
      const manager = createResponsePopupManager({ getMainWindow: () => null, focusWindow: vi.fn() })
      manager.showOrUpdate({ turnKey: 's1:t1', sessionId: 's1', text: 'Hi', status: 'done' })
      const popup = createdWindows[0]
      const start = { ...popup.bounds }
      const nav = (url: string) => popup.webContents.emit('will-navigate', { preventDefault: vi.fn() }, url)

      cursorPoint.x = start.x + 30
      cursorPoint.y = start.y + 10
      nav('hermes-response-popup:drag-start')
      cursorPoint.x -= 500
      cursorPoint.y += 200
      vi.advanceTimersByTime(20)
      expect(popup.bounds).toEqual({ ...start, x: start.x - 500, y: start.y + 200 })

      nav('hermes-response-popup:drag-end')
      cursorPoint.x += 300
      vi.advanceTimersByTime(50)
      expect(popup.bounds.x).toBe(start.x - 500)

      // A dragged popup still gets reused for the next answer (single popup).
      manager.showOrUpdate({ turnKey: 's1:t2', sessionId: 's1', text: 'Next', status: 'done' })
      expect(createdWindows).toHaveLength(1)
      manager.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
