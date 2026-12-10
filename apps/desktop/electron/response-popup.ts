import { BrowserWindow, clipboard, screen } from 'electron'

import type { WorkArea } from './notification-popup'

/**
 * Floating response popup window for active Hermes Desktop replies.
 *
 * Spawns at the top-right of the Hermes window, stays focus-free (`showInactive`),
 * and can be dragged freely outside Hermes (or onto another display) by its header.
 * Moving a popup leaves it pinned where the user placed it; subsequent questions
 * reuse an un-dragged top-right popup or open a fresh one without snapping back
 * any popup the user dragged away.
 */

export interface ResponsePopupPayload {
  turnKey: string
  sessionId: string
  question?: string
  text: string
  status: 'streaming' | 'done' | 'error'
}

export const RESPONSE_POPUP_WIDTH = 400
export const RESPONSE_POPUP_HEIGHT = 300
export const RESPONSE_POPUP_MIN_WIDTH = 280
export const RESPONSE_POPUP_MIN_HEIGHT = 160
export const RESPONSE_POPUP_MARGIN = 16
export const RESPONSE_POPUP_TOP_OFFSET = 48
export const RESPONSE_POPUP_MAX_OPEN = 4
export const RESPONSE_POPUP_DRAG_THRESHOLD_PX = 12

const CLOSE_URL = 'hermes-response-popup:close'
const FOCUS_URL = 'hermes-response-popup:focus'
const COPY_URL = 'hermes-response-popup:copy'
const TOGGLE_PIN_URL = 'hermes-response-popup:toggle-pin'

const MAX_DISMISSED_KEYS = 64

export function responsePopupBounds(mainBounds: WorkArea | null, workArea: WorkArea, cascadeIndex = 0): WorkArea {
  const step = Math.max(0, cascadeIndex) * 18
  const rawX = mainBounds
    ? mainBounds.x + mainBounds.width - RESPONSE_POPUP_WIDTH - RESPONSE_POPUP_MARGIN - step
    : workArea.x + workArea.width - RESPONSE_POPUP_WIDTH - RESPONSE_POPUP_MARGIN - step
  const rawY = mainBounds
    ? mainBounds.y + RESPONSE_POPUP_TOP_OFFSET + step
    : workArea.y + RESPONSE_POPUP_MARGIN + step

  const minX = workArea.x + 8
  const maxX = Math.max(minX, workArea.x + workArea.width - RESPONSE_POPUP_WIDTH - 8)
  const minY = workArea.y + 8
  const maxY = Math.max(minY, workArea.y + workArea.height - RESPONSE_POPUP_HEIGHT - 8)

  return {
    x: Math.round(Math.min(maxX, Math.max(minX, rawX))),
    y: Math.round(Math.min(maxY, Math.max(minY, rawY))),
    width: RESPONSE_POPUP_WIDTH,
    height: RESPONSE_POPUP_HEIGHT
  }
}

export function responsePopupHtml(): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
html,body{margin:0;height:100%;background:#181b22;color:#e5e7eb;font-family:"Segoe UI",system-ui,-apple-system,sans-serif;overflow:hidden}
.shell{display:flex;flex-direction:column;height:100%;border:1px solid rgba(255,255,255,.11);border-top:2px solid #55a583;background:#181b22}
.shell.error{border-top-color:#e5534b}
.header{-webkit-app-region:drag;display:flex;align-items:center;justify-content:space-between;gap:8px;height:36px;padding:0 10px 0 12px;background:#222631;border-bottom:1px solid rgba(255,255,255,.08);user-select:none;flex:none;cursor:grab}
.brand{display:flex;align-items:center;gap:8px;min-width:0}
.dot{width:8px;height:8px;border-radius:999px;background:#55a583;flex:none}
.shell.streaming .dot{animation:pulse 1.3s ease-in-out infinite}
.shell.error .dot{background:#e5534b;animation:none}
@keyframes pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.4;transform:scale(.85)}}
.title{font-size:12px;font-weight:600;color:#f3f4f6;letter-spacing:.01em}
.status{font-size:11px;color:#8fa3b7}
.drag-hint{font-size:10.5px;color:#667587;margin-left:2px;white-space:nowrap}
.actions{-webkit-app-region:no-drag;display:flex;align-items:center;gap:4px;flex:none}
.btn{appearance:none;border:1px solid transparent;background:transparent;color:#9aa8b8;font:inherit;font-size:11px;font-weight:500;padding:3px 7px;border-radius:5px;cursor:pointer;line-height:1.2;transition:background .12s ease,color .12s ease,border-color .12s ease}
.btn:hover{background:rgba(255,255,255,.09);color:#fff}
.btn.active{background:rgba(85,165,131,.16);border-color:rgba(85,165,131,.42);color:#7fd4b0}
.btn.close{font-size:13px;padding:2px 6px}
.btn.close:hover{background:rgba(229,83,75,.2);color:#ff8b85}
.question{flex:none;padding:6px 12px;background:rgba(255,255,255,.03);border-bottom:1px solid rgba(255,255,255,.06);font-size:11.5px;color:#93a4b7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.question strong{color:#c7d2de;font-weight:600}
.body{-webkit-app-region:no-drag;flex:1;overflow-y:auto;padding:12px 14px 14px;font-size:13px;line-height:1.52;color:#e5e7eb;user-select:text;word-wrap:break-word;overflow-wrap:anywhere}
.body::-webkit-scrollbar{width:7px}
.body::-webkit-scrollbar-thumb{background:rgba(255,255,255,.16);border-radius:999px}
.body::-webkit-scrollbar-track{background:transparent}
.body p{margin:0 0 8px}
.body p:last-child{margin-bottom:0}
.body h1,.body h2,.body h3{margin:10px 0 6px;color:#f8fafc;font-weight:600;line-height:1.3}
.body h1{font-size:15px}
.body h2{font-size:14px}
.body h3{font-size:13px}
.body ul,.body ol{margin:4px 0 8px 18px;padding:0}
.body li{margin:2px 0}
.body code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;background:rgba(255,255,255,.08);padding:1px 5px;border-radius:4px;color:#f3f4f6}
.body pre{margin:6px 0 8px;padding:9px 10px;border-radius:6px;background:#101319;border:1px solid rgba(255,255,255,.08);overflow-x:auto}
.body pre code{background:transparent;padding:0;font-size:11.5px;line-height:1.45;display:block;white-space:pre}
</style></head><body>
<div class="shell streaming" id="shell">
  <div class="header" id="header">
    <div class="brand">
      <span class="dot"></span>
      <span class="title">Hermes</span>
      <span class="status" id="status">Replying...</span>
      <span class="drag-hint">Drag out</span>
    </div>
    <div class="actions">
      <button class="btn" id="copy-btn" type="button" title="Copy response">Copy</button>
      <button class="btn active" id="pin-btn" type="button" title="Keep floating on top">Pin</button>
      <button class="btn" id="focus-btn" type="button" title="Focus Hermes window">Open</button>
      <button class="btn close" id="close-btn" type="button" title="Close">✕</button>
    </div>
  </div>
  <div class="question" id="question" hidden></div>
  <div class="body" id="body"></div>
</div>
<script>
const shell = document.getElementById('shell')
const statusEl = document.getElementById('status')
const questionEl = document.getElementById('question')
const bodyEl = document.getElementById('body')
const copyBtn = document.getElementById('copy-btn')
const pinBtn = document.getElementById('pin-btn')
const focusBtn = document.getElementById('focus-btn')
const closeBtn = document.getElementById('close-btn')
let copyTimer = null

const esc = s => String(s)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;')

const inlineFmt = raw => {
  const tokens = []
  let out = raw.replace(/\`([^\`]+)\`/g, (_m, code) => {
    tokens.push('<code>' + code + '</code>')
    return '\\u0000' + (tokens.length - 1) + '\\u0000'
  })
  out = out.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>')
  out = out.replace(/(^|[^*])\\*([^*\\n]+)\\*(?=[^*]|$)/g, '$1<em>$2</em>')
  return out.replace(/\\u0000(\\d+)\\u0000/g, (_m, idx) => tokens[Number(idx)] || '')
}

const renderBlock = raw => {
  const lines = raw.split('\\n')
  const html = []
  let listTag = null
  const closeList = () => { if (listTag) { html.push('</' + listTag + '>'); listTag = null } }
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) { closeList(); continue }
    const h = trimmed.match(/^(#{1,3})\\s+(.+)$/)
    if (h) { closeList(); html.push('<h' + h[1].length + '>' + inlineFmt(h[2]) + '</h' + h[1].length + '>'); continue }
    const ul = trimmed.match(/^[-*•]\\s+(.+)$/)
    if (ul) {
      if (listTag !== 'ul') { closeList(); listTag = 'ul'; html.push('<ul>') }
      html.push('<li>' + inlineFmt(ul[1]) + '</li>')
      continue
    }
    const ol = trimmed.match(/^\\d+[.)]\\s+(.+)$/)
    if (ol) {
      if (listTag !== 'ol') { closeList(); listTag = 'ol'; html.push('<ol>') }
      html.push('<li>' + inlineFmt(ol[1]) + '</li>')
      continue
    }
    closeList()
    html.push('<p>' + inlineFmt(trimmed) + '</p>')
  }
  closeList()
  return html.join('')
}

const renderMarkdown = text => {
  const safe = esc(String(text || '').replace(/\\r\\n?/g, '\\n'))
  const parts = safe.split(/\`\`\`([^\\n]*)\\n?([\\s\\S]*?)\`\`\`/g)
  let out = ''
  for (let i = 0; i < parts.length; i += 3) {
    if (parts[i]) out += renderBlock(parts[i])
    if (i + 2 < parts.length) out += '<pre><code>' + parts[i + 2].replace(/\\n$/, '') + '</code></pre>'
  }
  return out || '<p>Thinking…</p>'
}

window.__hermesResponsePin = pinned => {
  pinBtn.classList.toggle('active', Boolean(pinned))
}

window.__hermesResponseUpdate = payload => {
  if (!payload || typeof payload !== 'object') return
  const status = payload.status === 'error' ? 'error' : payload.status === 'done' ? 'done' : 'streaming'
  shell.className = 'shell ' + status
  statusEl.textContent = status === 'error' ? 'Error' : status === 'done' ? 'Ready' : 'Replying...'
  const q = String(payload.question || '').trim()
  if (q) {
    questionEl.hidden = false
    questionEl.innerHTML = '<strong>Q:</strong> ' + esc(q)
    questionEl.title = q
  } else {
    questionEl.hidden = true
    questionEl.textContent = ''
  }
  const nearBottom = bodyEl.scrollHeight - bodyEl.scrollTop - bodyEl.clientHeight <= 40
  bodyEl.innerHTML = renderMarkdown(payload.text || '')
  if (nearBottom) bodyEl.scrollTop = bodyEl.scrollHeight
}

copyBtn.addEventListener('click', () => {
  location.href = '${COPY_URL}'
  copyBtn.textContent = 'Copied'
  clearTimeout(copyTimer)
  copyTimer = setTimeout(() => { copyBtn.textContent = 'Copy' }, 1400)
})
pinBtn.addEventListener('click', () => { location.href = '${TOGGLE_PIN_URL}' })
focusBtn.addEventListener('click', () => { location.href = '${FOCUS_URL}' })
closeBtn.addEventListener('click', () => { location.href = '${CLOSE_URL}' })
</script></body></html>`
}

interface OpenPopupEntry {
  turnKey: string
  win: BrowserWindow
  spawnBounds: WorkArea
  dragged: boolean
  pinned: boolean
  loaded: boolean
  shown: boolean
  latestPayload: ResponsePopupPayload
}

export interface ResponsePopupManager {
  showOrUpdate: (payload: ResponsePopupPayload) => boolean
  close: (turnKey?: string) => void
  dispose: () => void
}

function getMainWindowBounds(mainWindow: BrowserWindow | null): WorkArea | null {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return null
  }
  if (typeof mainWindow.isMinimized === 'function' && mainWindow.isMinimized()) {
    return null
  }
  if (typeof mainWindow.isVisible === 'function' && !mainWindow.isVisible()) {
    return null
  }
  return mainWindow.getBounds()
}

function resolveWorkArea(mainBounds: WorkArea | null): WorkArea {
  if (mainBounds && typeof screen.getDisplayMatching === 'function') {
    return screen.getDisplayMatching(mainBounds).workArea
  }
  return screen.getPrimaryDisplay().workArea
}

export function createResponsePopupManager({
  getMainWindow,
  focusWindow
}: {
  getMainWindow: () => BrowserWindow | null
  focusWindow: (win: BrowserWindow) => void
}): ResponsePopupManager {
  const open: OpenPopupEntry[] = []
  const dismissedTurns = new Set<string>()
  const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(responsePopupHtml())}`

  const rememberDismissed = (turnKey: string) => {
    if (!turnKey) {
      return
    }
    dismissedTurns.delete(turnKey)
    dismissedTurns.add(turnKey)
    while (dismissedTurns.size > MAX_DISMISSED_KEYS) {
      const oldest = dismissedTurns.values().next().value
      if (oldest !== undefined) {
        dismissedTurns.delete(oldest)
      } else {
        break
      }
    }
  }

  const pushToWindow = (entry: OpenPopupEntry) => {
    if (!entry.loaded || entry.win.isDestroyed()) {
      return
    }
    const serialized = JSON.stringify(entry.latestPayload)
    void entry.win.webContents.executeJavaScript(`window.__hermesResponseUpdate(${serialized})`, true).catch(() => {})
    void entry.win.webContents.executeJavaScript(`window.__hermesResponsePin(${entry.pinned})`, true).catch(() => {})
  }

  const showOrUpdate = (rawPayload: ResponsePopupPayload): boolean => {
    if (!rawPayload || typeof rawPayload.turnKey !== 'string' || !rawPayload.turnKey) {
      return false
    }
    const payload: ResponsePopupPayload = {
      turnKey: rawPayload.turnKey,
      sessionId: String(rawPayload.sessionId ?? ''),
      ...(typeof rawPayload.question === 'string' && rawPayload.question.trim()
        ? { question: rawPayload.question.trim() }
        : {}),
      text: String(rawPayload.text ?? ''),
      status: rawPayload.status === 'error' ? 'error' : rawPayload.status === 'done' ? 'done' : 'streaming'
    }

    if (dismissedTurns.has(payload.turnKey)) {
      return false
    }

    // 1. Existing popup for this exact turnKey: stream into it without moving it.
    const exactMatch = open.find(entry => entry.turnKey === payload.turnKey && !entry.win.isDestroyed())
    if (exactMatch) {
      exactMatch.latestPayload = payload
      pushToWindow(exactMatch)
      return true
    }

    // 2. Reuse an un-dragged top-right popup for the new question so we don't clutter corners.
    const reusable = open.find(entry => !entry.dragged && !entry.win.isDestroyed())
    if (reusable) {
      reusable.turnKey = payload.turnKey
      reusable.latestPayload = payload
      pushToWindow(reusable)
      return true
    }

    // 3. All open popups were dragged elsewhere by the user (or none open): spawn in top-right of Hermes.
    while (open.length >= RESPONSE_POPUP_MAX_OPEN) {
      const oldest = open.shift()
      if (oldest && !oldest.win.isDestroyed()) {
        oldest.win.destroy()
      }
    }

    const mainBounds = getMainWindowBounds(getMainWindow())
    const area = resolveWorkArea(mainBounds)
    const spawnBounds = responsePopupBounds(mainBounds, area, open.length)

    const win = new BrowserWindow({
      ...spawnBounds,
      frame: false,
      transparent: false,
      backgroundColor: '#181b22',
      resizable: true,
      movable: true,
      minWidth: RESPONSE_POPUP_MIN_WIDTH,
      minHeight: RESPONSE_POPUP_MIN_HEIGHT,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: true,
      alwaysOnTop: true,
      hasShadow: true,
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false
      }
    })

    win.setAlwaysOnTop(true, 'floating')
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

    const entry: OpenPopupEntry = {
      turnKey: payload.turnKey,
      win,
      spawnBounds,
      dragged: false,
      pinned: true,
      loaded: false,
      shown: false,
      latestPayload: payload
    }

    win.on('move', () => {
      if (!entry.shown || win.isDestroyed()) {
        return
      }
      const b = win.getBounds()
      if (Math.hypot(b.x - entry.spawnBounds.x, b.y - entry.spawnBounds.y) >= RESPONSE_POPUP_DRAG_THRESHOLD_PX) {
        entry.dragged = true
      }
    })

    win.webContents.on('will-navigate', (event, url) => {
      event.preventDefault()

      if (url === CLOSE_URL) {
        rememberDismissed(entry.turnKey)
        if (!win.isDestroyed()) {
          win.close()
        }
        return
      }
      if (url === FOCUS_URL) {
        const mainWin = getMainWindow()
        if (mainWin && !mainWin.isDestroyed()) {
          focusWindow(mainWin)
        }
        return
      }
      if (url === COPY_URL) {
        void clipboard.writeText(entry.latestPayload.text)
        return
      }
      if (url === TOGGLE_PIN_URL) {
        entry.pinned = !entry.pinned
        if (!win.isDestroyed()) {
          win.setAlwaysOnTop(entry.pinned, entry.pinned ? 'floating' : 'normal')
          void win.webContents.executeJavaScript(`window.__hermesResponsePin(${entry.pinned})`, true).catch(() => {})
        }
      }
    })

    win.once('closed', () => {
      const idx = open.indexOf(entry)
      if (idx >= 0) {
        open.splice(idx, 1)
      }
    })

    win.webContents.once('did-finish-load', () => {
      entry.loaded = true
      pushToWindow(entry)
      if (!win.isDestroyed() && !entry.shown) {
        entry.shown = true
        if (typeof win.showInactive === 'function') {
          win.showInactive()
        } else {
          win.show()
        }
      }
    })

    open.push(entry)
    void win.loadURL(dataUrl).catch(() => {
      if (!win.isDestroyed()) {
        win.destroy()
      }
    })

    return true
  }

  const close = (turnKey?: string) => {
    if (turnKey) {
      rememberDismissed(turnKey)
      const target = open.find(entry => entry.turnKey === turnKey)
      if (target && !target.win.isDestroyed()) {
        target.win.close()
      }
      return
    }
    for (const entry of open.splice(0)) {
      if (!entry.win.isDestroyed()) {
        entry.win.destroy()
      }
    }
  }

  return {
    showOrUpdate,
    close,
    dispose: () => {
      for (const entry of open.splice(0)) {
        if (!entry.win.isDestroyed()) {
          entry.win.destroy()
        }
      }
      dismissedTurns.clear()
    }
  }
}
