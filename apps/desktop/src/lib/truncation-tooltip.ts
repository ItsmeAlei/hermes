// Hovering text that is cut off with an ellipsis shows the full text in a
// bubble just above the cursor, with no delay. Text that fits shows nothing.
// One document-level listener covers every `truncate` / line-clamp span in the
// app (model picker rows, sidebar session titles, ...), so call sites need no
// wrapper.

const BUBBLE_CLASS = 'truncation-tooltip'
const CURSOR_GAP = 14
const EDGE = 6
const MAX_ANCESTORS = 4

export function isTruncated(el: HTMLElement): boolean {
  const style = getComputedStyle(el)
  const clamped =
    style.webkitLineClamp !== 'none' && style.webkitLineClamp !== '' && style.webkitLineClamp !== undefined

  if (clamped) {
    return el.scrollHeight - el.clientHeight > 1
  }

  if (style.textOverflow !== 'ellipsis') {
    return false
  }

  return el.scrollWidth - el.clientWidth > 1
}

/** The nearest element (target or a close ancestor) whose own text is cut off. */
export function findTruncatedText(target: EventTarget | null): HTMLElement | null {
  let el = target instanceof Element ? target : null

  for (let depth = 0; el && depth <= MAX_ANCESTORS; depth++) {
    if (el instanceof HTMLElement && !el.isContentEditable && !(el instanceof HTMLInputElement) && isTruncated(el)) {
      return (el.textContent ?? '').trim() ? el : null
    }

    el = el.parentElement
  }

  return null
}

export function installTruncationTooltip(doc: Document = document): () => void {
  let bubble: HTMLDivElement | null = null
  let active: HTMLElement | null = null
  let stashedTitle: string | null = null

  const ensureBubble = () => {
    if (!bubble) {
      bubble = doc.createElement('div')
      bubble.className = BUBBLE_CLASS
      bubble.setAttribute('role', 'tooltip')
      bubble.dataset.slot = 'truncation-tooltip'
    }

    if (!bubble.isConnected) {
      doc.body.append(bubble)
    }

    return bubble
  }

  const place = (x: number, y: number) => {
    if (!bubble) {
      return
    }

    const view = doc.defaultView
    const vw = view?.innerWidth ?? 0
    const { width, height } = bubble.getBoundingClientRect()
    let left = x - width / 2
    let top = y - CURSOR_GAP - height

    left = Math.max(EDGE, Math.min(left, vw - width - EDGE))

    // No room above (top edge of the window): drop below the cursor instead.
    if (top < EDGE) {
      top = y + CURSOR_GAP + 6
    }

    bubble.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
  }

  const hide = () => {
    if (active && stashedTitle !== null) {
      active.setAttribute('title', stashedTitle)
    }

    active = null
    stashedTitle = null
    bubble?.remove()
  }

  const show = (el: HTMLElement, x: number, y: number) => {
    hide()
    active = el

    // The native title tooltip would appear later with the same text.
    stashedTitle = el.getAttribute('title')

    if (stashedTitle !== null) {
      el.removeAttribute('title')
    }

    const node = ensureBubble()
    node.textContent = (el.textContent ?? '').trim()
    place(x, y)
  }

  const onOver = (event: PointerEvent) => {
    if (event.pointerType === 'touch') {
      return
    }

    const el = findTruncatedText(event.target)

    if (!el) {
      if (active && !(event.target instanceof Node && active.contains(event.target))) {
        hide()
      }

      return
    }

    if (el !== active) {
      show(el, event.clientX, event.clientY)
    }
  }

  const onMove = (event: PointerEvent) => {
    if (active) {
      place(event.clientX, event.clientY)
    }
  }

  const onOut = (event: PointerEvent) => {
    if (!active) {
      return
    }

    const next = event.relatedTarget

    if (!(next instanceof Node) || !active.contains(next)) {
      hide()
    }
  }

  const opts = { capture: true, passive: true } as const

  doc.addEventListener('pointerover', onOver, opts)
  doc.addEventListener('pointermove', onMove, opts)
  doc.addEventListener('pointerout', onOut, opts)
  doc.addEventListener('pointerdown', hide, opts)
  doc.addEventListener('wheel', hide, opts)
  doc.addEventListener('keydown', hide, opts)
  doc.defaultView?.addEventListener('blur', hide)

  return () => {
    hide()
    doc.removeEventListener('pointerover', onOver, opts)
    doc.removeEventListener('pointermove', onMove, opts)
    doc.removeEventListener('pointerout', onOut, opts)
    doc.removeEventListener('pointerdown', hide, opts)
    doc.removeEventListener('wheel', hide, opts)
    doc.removeEventListener('keydown', hide, opts)
    doc.defaultView?.removeEventListener('blur', hide)
  }
}
