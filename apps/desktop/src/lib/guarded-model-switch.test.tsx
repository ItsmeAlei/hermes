// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ConfirmHost } from '@/components/confirm-host'
import { resetModelSwitchPromptSkip } from '@/store/model-switch-prompt-skip'

import { type GuardedModelSwitchResult, surfaceModelSwitchConfirm } from './guarded-model-switch'

vi.mock('@/store/notifications', () => ({
  notify: vi.fn(),
  notifyError: vi.fn()
}))

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  resetModelSwitchPromptSkip()
})

/** Shaped like the gateway's: blank lines separate the guard's paragraphs. */
const GUARD_MESSAGE =
  'This session holds ~206,172 tokens of context.\nSwitching re-reads it.\n\nContext window shrinks (1,000,000 → 256,000).'

type SwitchResult = GuardedModelSwitchResult & { value: string }

function ask(sessionId?: string) {
  const requestConfirmed = vi.fn(async (): Promise<SwitchResult> => ({ value: 'perplexity/sonar-deep-research' }))

  const answer = surfaceModelSwitchConfirm({
    confirmMessage: GUARD_MESSAGE,
    failureMessage: 'Model switch failed',
    model: 'perplexity/sonar-deep-research',
    requestConfirmed,
    sessionId
  })

  return { answer, requestConfirmed }
}

// The applier through the real `confirm()` atom, the real ConfirmHost mount
// and the real ConfirmDialog, so the choices a user actually sees are
// asserted (#112458: the toast it replaced had one "Confirm" and an ✕).
describe('surfaceModelSwitchConfirm through the shell dialog', () => {
  it('offers a decline that keeps the current model and keeps the guard paragraphs', async () => {
    render(<ConfirmHost />)

    const { answer, requestConfirmed } = ask()

    expect(await screen.findByRole('dialog')).toBeTruthy()

    // The gateway's line breaks survive: the description is not one run-on line.
    const description = screen.getByText(/Context window shrinks/)

    expect(description.textContent).toBe(GUARD_MESSAGE)

    fireEvent.click(screen.getByRole('button', { name: 'Keep current model' }))

    await expect(answer).resolves.toBe(false)
    expect(requestConfirmed).not.toHaveBeenCalled()
  })

  it('resends with confirmation only after "Switch anyway"', async () => {
    render(<ConfirmHost />)

    const { answer, requestConfirmed } = ask()

    fireEvent.click(await screen.findByRole('button', { name: 'Switch anyway' }))

    await expect(answer).resolves.toBe(true)
    expect(requestConfirmed).toHaveBeenCalledTimes(1)
  })

  it('"Don\'t ask again" switches now and stops asking in that session only', async () => {
    render(<ConfirmHost />)

    const first = ask('session-a')

    fireEvent.click(await screen.findByRole('button', { name: "Don't ask again" }))

    await expect(first.answer).resolves.toBe(true)
    expect(first.requestConfirmed).toHaveBeenCalledTimes(1)

    // Same session: no dialog, the confirmed resend goes straight out.
    const again = ask('session-a')

    await expect(again.answer).resolves.toBe(true)
    expect(again.requestConfirmed).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()

    // Another session still asks.
    const other = ask('session-b')

    expect(await screen.findByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep current model' }))
    await expect(other.answer).resolves.toBe(false)
    expect(other.requestConfirmed).not.toHaveBeenCalled()
  })

  it('hides "Don\'t ask again" when the switch has no session', async () => {
    render(<ConfirmHost />)

    const { answer } = ask()

    expect(await screen.findByRole('dialog')).toBeTruthy()
    expect(screen.queryByRole('button', { name: "Don't ask again" })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Keep current model' }))
    await expect(answer).resolves.toBe(false)
  })
})
