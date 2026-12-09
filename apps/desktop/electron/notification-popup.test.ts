import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: class {}, screen: {} }))

import { POPUP_HEIGHT, POPUP_MARGIN, POPUP_WIDTH, popupBounds, popupHtml } from './notification-popup'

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
})

it('plays its chime only when not silent', () => {
  expect(popupHtml({ title: 'Done' })).toContain('AudioContext')
  expect(popupHtml({ title: 'Done', silent: true })).not.toContain('AudioContext')
})
