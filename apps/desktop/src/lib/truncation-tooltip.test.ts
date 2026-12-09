// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'

import { installTruncationTooltip } from './truncation-tooltip'

function label(text: string, { cut, title }: { cut: boolean; title?: string }) {
  const el = document.createElement('span')
  el.textContent = text
  el.style.textOverflow = 'ellipsis'
  el.style.overflow = 'hidden'

  if (title) {
    el.title = title
  }

  Object.defineProperty(el, 'clientWidth', { configurable: true, value: 100 })
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: cut ? 180 : 100 })
  document.body.append(el)

  return el
}

function pointer(type: string, target: Element, init: PointerEventInit = {}) {
  target.dispatchEvent(
    new PointerEvent(type, { bubbles: true, clientX: 50, clientY: 300, pointerType: 'mouse', ...init })
  )
}

const bubble = () => document.querySelector<HTMLElement>('[data-slot="truncation-tooltip"]')

let uninstall: (() => void) | undefined

afterEach(() => {
  uninstall?.()
  document.body.innerHTML = ''
})

describe('truncation tooltip', () => {
  it('shows the full text above the cursor at once when the label is cut off', () => {
    uninstall = installTruncationTooltip()
    const el = label('DeepSeek V4.1 Flash Thinking', { cut: true })

    pointer('pointerover', el)

    expect(bubble()?.textContent).toBe('DeepSeek V4.1 Flash Thinking')
    expect(bubble()?.style.transform).toMatch(/translate/)
  })

  it('shows nothing when the label fits', () => {
    uninstall = installTruncationTooltip()
    pointer('pointerover', label('Short', { cut: false }))

    expect(bubble()).toBeNull()
  })

  it('finds the cut-off label from a child and hides on leave', () => {
    uninstall = installTruncationTooltip()
    const el = label('', { cut: true })
    const inner = document.createElement('b')
    inner.textContent = 'A very long session title'
    el.append(inner)

    pointer('pointerover', inner)
    expect(bubble()?.textContent).toBe('A very long session title')

    pointer('pointerout', el, { relatedTarget: document.body })
    expect(bubble()).toBeNull()
  })

  it('suppresses the native title while open and restores it after', () => {
    uninstall = installTruncationTooltip()
    const el = label('Long name here', { cut: true, title: 'Long name here' })

    pointer('pointerover', el)
    expect(el.hasAttribute('title')).toBe(false)

    pointer('pointerdown', el)
    expect(bubble()).toBeNull()
    expect(el.getAttribute('title')).toBe('Long name here')
  })
})
