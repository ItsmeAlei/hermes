/**
 * A flat, pointer-following drag chip — the shared "what am I holding"
 * affordance for in-app pointer drags. Plain DOM (no React) so it survives a
 * pointer-capture drag without re-renders and tears down synchronously on Esc.
 *
 * A solid, opaque surface with the dragged item's label, dimmed by its text
 * color rather than by opacity. The sidebar surface can be transparent, and a
 * see-through chip let the row under the pointer show through its label, so
 * the chip paints the editor card color and a faint shadow to stay legible.
 * Any pointer drag whose source does not stay visibly "held" can reuse this (the drag primitive in
 * `pane-shell/tree/renderer/drag-session.ts`, and anything built on it).
 */

/** How far (px) the chip trails the pointer so it never sits under the cursor. */
const OFFSET_X = 14
const OFFSET_Y = 12

export interface DragGhost {
  /** Reposition the chip near the current pointer point. */
  moveTo(x: number, y: number): void
  /** Remove the chip from the DOM. Idempotent. */
  destroy(): void
}

export function createDragGhost(label: string): DragGhost {
  const el = document.createElement('div')

  el.textContent = label
  el.style.cssText =
    'position:fixed;left:0;top:0;z-index:9999;pointer-events:none;max-width:16rem;overflow:hidden;' +
    'text-overflow:ellipsis;white-space:nowrap;padding:0.25rem 0.625rem;border-radius:6px;' +
    'background:var(--dt-card);color:var(--ui-text-secondary);' +
    'box-shadow:0 1px 3px rgb(0 0 0 / 0.25);font-size:0.75rem;font-weight:500;will-change:transform'
  document.body.appendChild(el)

  return {
    moveTo(x, y) {
      el.style.transform = `translate3d(${x + OFFSET_X}px, ${y + OFFSET_Y}px, 0)`
    },
    destroy() {
      el.remove()
    }
  }
}
