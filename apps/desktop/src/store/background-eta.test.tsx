import { beforeEach, describe, expect, it } from 'vitest'

import {
  backgroundEta,
  expectedDurationMs,
  formatElapsed,
  formatRemaining,
  recordBackgroundRun
} from './background-eta'
import type { ComposerStatusItem } from './composer-status'

const proc = (over: Partial<ComposerStatusItem>): ComposerStatusItem => ({
  id: over.id ?? 'p1',
  state: 'running',
  title: over.command ?? 'npm test',
  type: 'background',
  ...over
})

describe('background ETA', () => {
  beforeEach(() => window.localStorage.clear())

  it('knows a bare sleep and learns from past clean runs', () => {
    expect(expectedDurationMs('sleep 90')).toBe(90_000)
    expect(expectedDurationMs('sleep 2m')).toBe(120_000)
    expect(expectedDurationMs('sleep 5 && make')).toBeUndefined()
    expect(expectedDurationMs('pnpm build')).toBeUndefined()

    recordBackgroundRun('pnpm  build', 60_000)
    recordBackgroundRun('pnpm build', 240_000)
    recordBackgroundRun('pnpm build', 90_000)
    recordBackgroundRun('pnpm build', 500) // too short to count

    expect(expectedDurationMs('pnpm build')).toBe(90_000)
  })

  it('shows the longest time left only when every running process has a basis', () => {
    const expected = (cmd: string) => ({ a: 300_000, b: 120_000 })[cmd]
    const now = 1_000_000
    const a = proc({ command: 'a', id: 'a', startedAt: now - 60_000 })
    const b = proc({ command: 'b', id: 'b', startedAt: now - 30_000 })

    expect(backgroundEta([a, b], now, expected)).toEqual({ kind: 'remaining', ms: 240_000 })

    const c = proc({ command: 'c', id: 'c', startedAt: now - 200_000 })
    expect(backgroundEta([a, b, c], now, expected)).toEqual({ kind: 'elapsed', ms: 200_000 })
  })

  it('marks a run past its estimate overdue, never negative', () => {
    const now = 1_000_000
    const late = proc({ command: 'a', startedAt: now - 400_000 })

    expect(backgroundEta([late], now, () => 300_000)).toEqual({ kind: 'overdue', ms: 400_000 })
    expect(backgroundEta([proc({ startedAt: now + 5_000 })], now, () => undefined)).toEqual({ kind: 'elapsed', ms: 0 })
    expect(backgroundEta([proc({})], now, () => 1)).toBeNull()
    expect(backgroundEta([proc({ state: 'done', startedAt: 1 })], now, () => undefined)).toBeNull()
  })

  it('holds the countdown still for time spent on a roadblock', () => {
    const now = 1_000_000
    const run = proc({ command: 'a', startedAt: now - 400_000 })

    // 400s in, 300s expected, 150s of it stuck waiting: 50s left, not overdue.
    expect(backgroundEta([run], now, () => 300_000, 150_000)).toEqual({ kind: 'remaining', ms: 50_000 })
    // A pause longer than the run itself cannot push past the full estimate.
    expect(backgroundEta([run], now, () => 300_000, 900_000)).toEqual({ kind: 'remaining', ms: 300_000 })
  })

  it('formats elapsed exactly and time left rounded up', () => {
    expect(formatElapsed(45_900)).toBe('45s')
    expect(formatElapsed(185_000)).toBe('3m')
    expect(formatElapsed(3_900_000)).toBe('1h 5m')
    expect(formatRemaining(59_000)).toBe('<1m')
    expect(formatRemaining(121_000)).toBe('~3m')
    expect(formatRemaining(3_600_000)).toBe('~1h')
  })
})
