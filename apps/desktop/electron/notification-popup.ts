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

export const POPUP_WIDTH = 340
export const POPUP_HEIGHT = 96
export const POPUP_GAP = 10
export const POPUP_MARGIN = 14
export const POPUP_VISIBLE_MS = 6500
export const POPUP_MAX_STACK = 4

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
  const accent = popup.tone === 'error' ? '#e5534b' : '#5ba3e6'
  const title = escapeHtml(popup.title.trim() || 'Hermes')
  const body = escapeHtml((popup.body ?? '').trim())
  const iconHtml = icon
    ? `<img class="icon" src="${escapeHtml(icon)}" alt="">`
    : '<div class="icon placeholder">H</div>'

  return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent;font-family:"Segoe UI",system-ui,sans-serif;user-select:none;cursor:pointer}
.card{position:absolute;inset:0;display:flex;align-items:center;gap:12px;padding:0 14px 0 12px;box-sizing:border-box;
background:linear-gradient(135deg,#1e2a38 0%,#141b24 100%);border:1px solid rgba(255,255,255,.08);border-left:3px solid ${accent};
border-radius:6px;box-shadow:0 8px 24px rgba(0,0,0,.45);color:#c7d5e0;transform:translateY(120%);opacity:0;
transition:transform .32s cubic-bezier(.2,.8,.2,1),opacity .32s ease}
.card.in{transform:translateY(0);opacity:1}
.card.out{transform:translateY(120%);opacity:0;transition-duration:.28s}
.card:hover{background:linear-gradient(135deg,#253447 0%,#18212c 100%)}
.icon{width:56px;height:56px;border-radius:4px;flex:none;object-fit:cover}
.placeholder{display:flex;align-items:center;justify-content:center;background:${accent};color:#fff;font-weight:700;font-size:26px}
.text{min-width:0;flex:1}
.app{font-size:11px;letter-spacing:.04em;text-transform:uppercase;color:#7f95a8;margin-bottom:2px}
.title{font-size:14px;font-weight:600;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.body{font-size:12.5px;line-height:1.35;color:#9fb3c4;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-top:2px}
.close{position:absolute;top:4px;right:6px;font-size:14px;color:#6b7f90;padding:2px 4px;line-height:1}
.close:hover{color:#fff}
</style></head><body>
<div class="card" id="card">${iconHtml}<div class="text"><div class="app">Hermes</div><div class="title">${title}</div>${body ? `<div class="body">${body}</div>` : ''}</div><div class="close" id="close">✕</div></div>
<script>
const card=document.getElementById('card');let timer;let leaving=false;
const leave=verb=>{if(leaving)return;leaving=true;clearTimeout(timer);card.classList.remove('in');card.classList.add('out');setTimeout(()=>{location.href=verb},verb==='${CLICK_URL}'?0:300)};
const arm=()=>{clearTimeout(timer);timer=setTimeout(()=>leave('${CLOSE_URL}'),${POPUP_VISIBLE_MS})};
requestAnimationFrame(()=>requestAnimationFrame(()=>card.classList.add('in')));arm();
card.addEventListener('mouseenter',()=>clearTimeout(timer));card.addEventListener('mouseleave',arm);
document.getElementById('close').addEventListener('click',e=>{e.stopPropagation();leave('${CLOSE_URL}')});
card.addEventListener('click',()=>leave('${CLICK_URL}'));
${popup.silent ? '' : `try{const a=new AudioContext();[[660,0],[990,.11]].forEach(([f,t])=>{const o=a.createOscillator(),g=a.createGain();o.type='sine';o.frequency.value=f;g.gain.setValueAtTime(0,a.currentTime+t);g.gain.linearRampToValueAtTime(.12,a.currentTime+t+.015);g.gain.exponentialRampToValueAtTime(.0001,a.currentTime+t+.35);o.connect(g).connect(a.destination);o.start(a.currentTime+t);o.stop(a.currentTime+t+.4)})}catch{}`}
</script></body></html>`
}

export interface PopupNotifier {
  show: (popup: PopupNotification, onClick: () => void) => boolean
  dispose: () => void
}

export function createPopupNotifier({ getIconPath }: { getIconPath: () => string | undefined }): PopupNotifier {
  const open: BrowserWindow[] = []
  let icon: string | undefined | null = null

  const workArea = (): WorkArea => screen.getPrimaryDisplay().workArea

  const relayout = () => {
    const area = workArea()
    open.forEach((win, index) => {
      if (!win.isDestroyed()) {
        win.setBounds(popupBounds(area, index))
      }
    })
  }

  const show = (popup: PopupNotification, onClick: () => void): boolean => {
    if (icon === null) {
      icon = iconDataUrl(getIconPath())
    }

    // Oldest goes first when the stack is full.
    while (open.length >= POPUP_MAX_STACK) {
      open.shift()?.destroy()
    }

    const win = new BrowserWindow({
      ...popupBounds(workArea(), open.length),
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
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

    // 'screen-saver' sits above borderless-fullscreen games and other topmost windows.
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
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
      const index = open.indexOf(win)

      if (index >= 0) {
        open.splice(index, 1)
        relayout()
      }
    })
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) {
        win.showInactive()
      }
    })

    open.push(win)
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(popupHtml(popup, icon))}`).catch(() => {
      win.destroy()
    })

    return true
  }

  return {
    show,
    dispose: () => {
      for (const win of open.splice(0)) {
        win.destroy()
      }
    }
  }
}
