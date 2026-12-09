import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { recordBackgroundRun } from '@/store/background-eta'
import type { ComposerStatusItem } from '@/store/composer-status'
import { $gatewayRetrying } from '@/store/gateway-retrying'
import { type ApprovalRequest, clearApprovalRequest, setApprovalRequest } from '@/store/prompts'
import { $sessions } from '@/store/session'
import { $sessionRetryAt } from '@/store/task-roadblocks'
import type { SessionInfo } from '@/types/hermes'

import { SessionTaskEta } from './background-eta'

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

describe('SessionTaskEta', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    $sessions.set([{ id: 'stored-1', title: 'Fix login' } as SessionInfo])
    clearApprovalRequest()
    $sessionRetryAt.set({})
    $gatewayRetrying.set(false)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    $sessions.set([])
    clearApprovalRequest()
    $sessionRetryAt.set({})
  })

  const renderEta = (items: ComposerStatusItem[], storedSessionId = 'stored-1') =>
    render(<SessionTaskEta items={items} sessionId="rt-1" storedSessionId={storedSessionId} />)

  it('names the session with elapsed time when the command has no history, ticking', () => {
    renderEta([running()])
    expect(screen.getByText('Fix login: running 30s')).toBeTruthy()

    act(() => {
      vi.advanceTimersByTime(45_000)
    })
    expect(screen.getByText('Fix login: running 1m')).toBeTruthy()
  })

  it('shows the time left from earlier runs of the same command', () => {
    recordBackgroundRun('pnpm build', 4 * 60_000)
    renderEta([running()])

    expect(screen.getByText('Fix login: ~4m left')).toBeTruthy()
  })

  it('falls back to a generic name for an untitled session', () => {
    recordBackgroundRun('pnpm build', 4 * 60_000)
    renderEta([running()], 'stored-unknown')

    expect(screen.getByText('This session: ~4m left')).toBeTruthy()
  })

  it('holds the countdown while waiting for approval, so the ETA moves later', () => {
    recordBackgroundRun('pnpm build', 3 * 60_000)
    renderEta([running({ startedAt: NOW })])
    expect(screen.getByText('Fix login: ~3m left')).toBeTruthy()

    act(() => {
      setApprovalRequest({ sessionId: 'rt-1' } as ApprovalRequest)
    })
    expect(screen.getByText('· waiting for approval')).toBeTruthy()

    // Five stuck minutes would have run a 3m estimate out; it stays put instead.
    act(() => {
      vi.advanceTimersByTime(5 * 60_000)
    })
    expect(screen.getByText('Fix login: ~3m left')).toBeTruthy()

    act(() => {
      clearApprovalRequest()
    })
    act(() => {
      vi.advanceTimersByTime(61_000)
    })
    expect(screen.getByText('Fix login: ~2m left')).toBeTruthy()
    expect(screen.queryByText(/waiting for approval/)).toBeNull()
  })

  it('names a retry for a short window and an overrun as longer than usual', () => {
    recordBackgroundRun('pnpm build', 60_000)
    renderEta([running({ startedAt: NOW - 90_000 })])
    expect(screen.getByText('Fix login: longer than usual · 1m')).toBeTruthy()

    act(() => {
      $sessionRetryAt.set({ 'rt-1': NOW })
    })
    expect(screen.getByText('· retrying')).toBeTruthy()

    act(() => {
      vi.advanceTimersByTime(31_000)
    })
    expect(screen.queryByText(/retrying/)).toBeNull()
  })

  it('keeps the plain count once nothing is running', () => {
    renderEta([running({ state: 'done' })])

    expect(screen.getByText('1 Background')).toBeTruthy()
  })
})
