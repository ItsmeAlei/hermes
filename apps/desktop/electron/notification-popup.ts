import fs from 'node:fs'

import { BrowserWindow, screen } from 'electron'

/**
 * Corner popup for finished turns/tasks: a small frameless card that slides up
 * in the bottom-right of the work area, stays above other apps (games
 * included), never takes focus, and fades out on its own. Several stack upward.
 *
 * The card is a self-contained data: page with no preload and no node. It
 * talks back by navigating to `hermes-popup:<verb>`, which main cancels in
 * `will-navigate`: the page can ask for nothing but click and close.
 */

export interface PopupNotification {
  title: string
  body?: string
  silent?: boolean
  /** Kind of event, picks the accent stripe (error = red). */
  tone?: 'done' | 'error'
}

export const POPUP_WIDTH = 360
export const POPUP_HEIGHT = 108
export const POPUP_GAP = 10
export const POPUP_MARGIN = 14
export const POPUP_VISIBLE_MS = 6500
export const POPUP_MAX_STACK = 4
const POPUP_DRAG_THRESHOLD_PX = 10

const CLICK_URL = 'hermes-popup:click'
const CLOSE_URL = 'hermes-popup:close'

export interface WorkArea {
  x: number
  y: number
  width: number
  height: number
}

/** Bounds of the popup at stack slot `index` (0 = bottom). */
export function popupBounds(area: WorkArea, index: number): WorkArea {
  return {
    x: Math.round(area.x + area.width - POPUP_WIDTH - POPUP_MARGIN),
    y: Math.round(area.y + area.height - POPUP_MARGIN - (index + 1) * POPUP_HEIGHT - index * POPUP_GAP),
    width: POPUP_WIDTH,
    height: POPUP_HEIGHT
  }
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch)

/** Data URL of a PNG/ICO icon, or undefined if it can't be read. */
export function iconDataUrl(iconPath: string | undefined): string | undefined {
  if (!iconPath) {
    return undefined
  }

  try {
    const mime = iconPath.toLowerCase().endsWith('.ico') ? 'image/x-icon' : 'image/png'

    return `data:${mime};base64,${fs.readFileSync(iconPath).toString('base64')}`
  } catch {
    return undefined
  }
}

export function popupHtml(popup: PopupNotification, icon?: string): string {
  const isError = popup.tone === 'error'
  const accent = isError ? '#e5534b' : '#55a583'
  const glow = isError ? 'rgba(229,83,75,.2)' : 'rgba(85,165,131,.22)'
  const title = escapeHtml(popup.title.trim() || 'Hermes')
  const body = escapeHtml((popup.body ?? '').trim())
  const iconHtml = icon
    ? `<img class="icon" src="${escapeHtml(icon)}" alt="">`
    : '<div class="icon placeholder">H</div>'

  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
*{box-sizing:border-box}
html,body{margin:0;height:100%;overflow:hidden;background:transparent;font-family:"Segoe UI",system-ui,-apple-system,sans-serif;user-select:none}
.card{position:absolute;inset:0;display:flex;flex-direction:column;
background:linear-gradient(145deg,rgba(25,30,42,.97) 0%,rgba(14,18,26,.98) 100%);
border:1px solid rgba(255,255,255,.12);border-top:2px solid ${accent};
border-radius:14px;box-shadow:0 16px 38px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.07);
color:#d4dfeb;transform:translateY(120%);opacity:0;overflow:hidden;
transition:transform .32s cubic-bezier(.2,.8,.2,1),opacity .32s ease,background .15s ease}
.card::before{content:"";position:absolute;inset:-40px auto auto -30px;width:150px;height:150px;background:radial-gradient(circle,${glow} 0%,transparent 70%);pointer-events:none}
.card.in{transform:translateY(0);opacity:1}
.card.out{transform:translateY(120%);opacity:0;transition-duration:.28s}
.card:hover{background:linear-gradient(145deg,rgba(31,37,52,.98) 0%,rgba(17,22,32,.99) 100%)}
.drag-strip{-webkit-app-region:drag;height:22px;display:flex;align-items:center;justify-content:space-between;padding:4px 8px 0 12px;cursor:grab;position:relative;z-index:2}
.brand{display:flex;align-items:center;gap:6px}
.dot{width:6px;height:6px;border-radius:999px;background:${accent};box-shadow:0 0 8px ${accent}}
.app{font-size:10px;font-weight:600;letter-spacing:.08em;text-transform:uppercase;color:#8ea1b5}
.grip{width:28px;height:3px;border-radius:999px;background:rgba(255,255,255,.18);transition:background .15s ease}
.drag-strip:hover .grip{background:rgba(255,255,255,.36)}
.close{-webkit-app-region:no-drag;width:20px;height:20px;border-radius:999px;display:flex;align-items:center;justify-content:center;font-size:12px;color:#7a8d9f;cursor:pointer;transition:background .12s ease,color .12s ease}
.close:hover{background:rgba(255,255,255,.12);color:#fff}
.content{-webkit-app-region:no-drag;flex:1;display:flex;align-items:center;gap:12px;padding:2px 14px 10px;cursor:pointer;position:relative;z-index:1;min-height:0}
.icon{width:52px;height:52px;border-radius:10px;flex:none;object-fit:cover;border:1px solid rgba(255,255,255,.12);box-shadow:0 4px 12px rgba(0,0,0,.35)}
.placeholder{display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,${accent},#2e6b54);color:#fff;font-weight:700;font-size:24px}
.text{min-width:0;flex:1}
.title{font-size:13.5px;font-weight:600;letter-spacing:-.01em;color:#f8fafc;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.body{font-size:12px;line-height:1.38;color:#a7bacb;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-top:3px}
.progress{position:absolute;left:0;right:0;bottom:0;height:2px;background:${accent};opacity:.65;transform-origin:left center;transition:transform ${POPUP_VISIBLE_MS}ms linear}
.card.pinned .progress{display:none}
</style></head><body>
<div class="card" id="card">
  <div class="drag-strip" title="Drag anywhere">
    <div class="brand"><span class="dot"></span><span class="app">Hermes</span></div>
    <div class="grip"></div>
    <div class="close" id="close" title="Close">✕</div>
  </div>
  <div class="content" id="content">
    ${iconHtml}
    <div class="text"><div class="title">${title}</div>${body ? `<div class="body">${body}</div>` : ''}</div>
  </div>
  <div class="progress" id="progress"></div>
</div>
<script>
const card=document.getElementById('card');const prog=document.getElementById('progress');const content=document.getElementById('content');let timer;let leaving=false;let pinned=false;
const leave=verb=>{if(leaving)return;leaving=true;clearTimeout(timer);card.classList.remove('in');card.classList.add('out');setTimeout(()=>{location.href=verb},verb==='${CLICK_URL}'?0:300)};
const arm=()=>{if(pinned)return;clearTimeout(timer);prog.style.transition='transform ${POPUP_VISIBLE_MS}ms linear';prog.style.transform='scaleX(0)';timer=setTimeout(()=>leave('${CLOSE_URL}'),${POPUP_VISIBLE_MS})};
window.__hermesNotifyPin=()=>{pinned=true;clearTimeout(timer);card.classList.add('pinned')};
requestAnimationFrame(()=>requestAnimationFrame(()=>{card.classList.add('in');arm()}));
card.addEventListener('mouseenter',()=>{clearTimeout(timer);prog.style.transition='none';prog.style.transform='scaleX(1)'});
card.addEventListener('mouseleave',arm);
document.getElementById('close').addEventListener('click',e=>{e.stopPropagation();leave('${CLOSE_URL}')});
content.addEventListener('click',()=>leave('${CLICK_URL}'));
${popup.silent ? '' : `try{const a=new AudioContext();[[660,0],[990,.11]].forEach(([f,t])=>{const o=a.createOscillator(),g=a.createGain();o.type='sine';o.frequency.value=f;g.gain.setValueAtTime(0,a.currentTime+t);g.gain.linearRampToValueAtTime(.12,a.currentTime+t+.015);g.gain.exponentialRampToValueAtTime(.0001,a.currentTime+t+.35);o.connect(g).connect(a.destination);o.start(a.currentTime+t);o.stop(a.currentTime+t+.4)})}catch{}`}
</script></body></html>`
}

export interface PopupNotifier {
  show: (popup: PopupNotification, onClick: () => void) => boolean
  dispose: () => void
}

interface OpenCornerEntry {
  dragged: boolean
  shown: boolean
  spawnBounds: WorkArea
  win: BrowserWindow
}

export function createPopupNotifier({ getIconPath }: { getIconPath: () => string | undefined }): PopupNotifier {
  const open: OpenCornerEntry[] = []
  let icon: string | undefined | null = null

  const workArea = (): WorkArea => screen.getPrimaryDisplay().workArea

  const relayout = () => {
    const area = workArea()
    let slot = 0
    for (const entry of open) {
      if (entry.win.isDestroyed() || entry.dragged) {
        continue
      }
      const next = popupBounds(area, slot)
      entry.spawnBounds = next
      entry.win.setBounds(next)
      slot += 1
    }
  }

  const show = (popup: PopupNotification, onClick: () => void): boolean => {
    if (icon === null) {
      icon = iconDataUrl(getIconPath())
    }

    // Oldest goes first when the stack is full.
    while (open.length >= POPUP_MAX_STACK) {
      open.shift()?.win.destroy()
    }

    const area = workArea()
    const slot = open.filter(entry => !entry.dragged && !entry.win.isDestroyed()).length
    const spawnBounds = popupBounds(area, slot)

    const win = new BrowserWindow({
      ...spawnBounds,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        devTools: false,
        autoplayPolicy: 'no-user-gesture-required'
      }
    })

    const entry: OpenCornerEntry = {
      dragged: false,
      shown: false,
      spawnBounds,
      win
    }

    // 'screen-saver' sits above borderless-fullscreen games and other topmost windows.
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.on('move', () => {
      if (!entry.shown || win.isDestroyed() || entry.dragged) {
        return
      }
      const b = win.getBounds()
      if (Math.hypot(b.x - entry.spawnBounds.x, b.y - entry.spawnBounds.y) >= POPUP_DRAG_THRESHOLD_PX) {
        entry.dragged = true
        void win.webContents.executeJavaScript('window.__hermesNotifyPin && window.__hermesNotifyPin()', true).catch(() => {})
      }
    })
    win.webContents.on('will-navigate', (event, url) => {
      event.preventDefault()

      if (url === CLICK_URL) {
        onClick()
      }

      if (url === CLICK_URL || url === CLOSE_URL) {
        win.destroy()
      }
    })
    win.once('closed', () => {
      const index = open.indexOf(entry)

      if (index >= 0) {
        open.splice(index, 1)
        relayout()
      }
    })
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) {
        entry.shown = true
        win.showInactive()
      }
    })

    open.push(entry)
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(popupHtml(popup, icon))}`).catch(() => {
      win.destroy()
    })

    return true
  }

  return {
    show,
    dispose: () => {
      for (const entry of open.splice(0)) {
        entry.win.destroy()
      }
    }
  }
}
