import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { recordBackgroundRun } from '@/store/background-eta'
import type { ComposerStatusItem } from '@/store/composer-status'

import { BackgroundEtaLabel } from './background-eta'

const NOW = 1_700_000_000_000

const running = (over: Partial<ComposerStatusItem> = {}): ComposerStatusItem => ({
  command: 'pnpm build',
  id: 'p1',
  startedAt: NOW - 30_000,
  state: 'running',
  title: 'pnpm build',
  type: 'background',
  ...over
})

describe('BackgroundEtaLabel', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('shows elapsed time when the command has no history, ticking', () => {
    render(<BackgroundEtaLabel items={[running()]} />)
    expect(screen.getByText('running 30s')).toBeTruthy()

    act(() => {
      vi.advanceTimersByTime(45_000)
    })
    expect(screen.getByText('running 1m')).toBeTruthy()
  })

  it('shows time left from earlier runs of the same command', () => {
    recordBackgroundRun('pnpm build', 4 * 60_000)
    render(<BackgroundEtaLabel items={[running()]} />)

    expect(screen.getByText('~4m left')).toBeTruthy()
  })

  it('renders nothing once nothing is running', () => {
    const { container } = render(<BackgroundEtaLabel items={[running({ state: 'done' })]} />)

    expect(container.textContent).toBe('')
  })
})
