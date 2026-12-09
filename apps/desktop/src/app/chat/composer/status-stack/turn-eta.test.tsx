import { act, cleanup, render, screen } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PRIMARY_SESSION_VIEW, type SessionView, SessionViewProvider } from '@/app/chat/session-view'
import { $gatewayRetrying } from '@/store/gateway-retrying'
import { $sessionRetryAt } from '@/store/task-roadblocks'
import { expectedTurnMs, recordTurnDuration } from '@/store/turn-eta'

import { TurnEtaLine, useTurnDurationRecorder } from './turn-eta'

const NOW = 1_700_000_000_000

function makeView() {
  const $busy = atom(false)
  const $turnStartedAt = atom<number | null>(null)
  const view: SessionView = { ...PRIMARY_SESSION_VIEW, $busy, $model: atom('m1'), $turnStartedAt }

  return { $busy, $turnStartedAt, view }
}

function Harness({ view }: { view: SessionView }) {
  return (
    <SessionViewProvider value={view}>
      <Recorder />
      <TurnEtaLine sessionId="s1" />
    </SessionViewProvider>
  )
}

function Recorder() {
  useTurnDurationRecorder('s1')

  return null
}

describe('TurnEtaLine', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    $sessionRetryAt.set({})
    $gatewayRetrying.set(false)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('shows nothing while idle and a projected ETA the moment a turn starts', () => {
    const { $busy, $turnStartedAt, view } = makeView()
    render(<Harness view={view} />)
    expect(screen.queryByText(/ETA/)).toBeNull()

    act(() => {
      $turnStartedAt.set(NOW)
      $busy.set(true)
    })

    expect(screen.getByText(/^ETA .* · ~1m left$/)).toBeTruthy()
  })

  it('learns from a turn that finishes on its own', () => {
    recordTurnDuration(120_000, 'm1')
    const { $busy, $turnStartedAt, view } = makeView()
    render(<Harness view={view} />)

    act(() => {
      $turnStartedAt.set(NOW)
      $busy.set(true)
    })
    expect(screen.getByText(/~2m left/)).toBeTruthy()

    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    act(() => {
      $busy.set(false)
      $turnStartedAt.set(null)
    })

    // Median of 120s and 30s.
    expect(expectedTurnMs('m1')).toBe(75_000)
  })

  it('says so when a turn runs past its projection', () => {
    const { $busy, $turnStartedAt, view } = makeView()
    render(<Harness view={view} />)

    act(() => {
      $turnStartedAt.set(NOW)
      $busy.set(true)
    })
    act(() => {
      vi.advanceTimersByTime(90_000)
    })

    expect(screen.getByText('Taking longer than usual · 1m')).toBeTruthy()
  })
})
