import { cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/themes/context', () => ({
  useTheme: () => ({ resolvedMode: 'light', setMode: vi.fn() })
}))

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
})

afterEach(() => {
  cleanup()
  window.document.body.innerHTML = ''
  vi.restoreAllMocks()
})

async function pressDeleteOn(target: HTMLElement) {
  const { useKeybinds } = await import('./use-keybinds')
  const deleteSelectedSession = vi.fn()

  renderHook(
    () =>
      useKeybinds({
        archiveSelectedSession: vi.fn(),
        deleteSelectedSession,
        openNewSessionTab: vi.fn(),
        requestGateway: vi.fn(),
        startFreshSession: vi.fn(),
        toggleCommandCenter: vi.fn(),
        toggleSelectedPin: vi.fn()
      }),
    { wrapper: ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter> }
  )

  window.document.body.append(target)
  target.focus()
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, code: 'Delete', key: 'Delete' }))

  return deleteSelectedSession
}

it('asks to delete the selected session when Delete is pressed outside a text field', async () => {
  const row = document.createElement('button')

  expect(await pressDeleteOn(row)).toHaveBeenCalledOnce()
})

it('leaves Delete to the text field while the user is typing', async () => {
  const composer = document.createElement('textarea')

  expect(await pressDeleteOn(composer)).not.toHaveBeenCalled()
})
