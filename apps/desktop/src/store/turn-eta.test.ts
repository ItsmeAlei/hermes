// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'

import { DEFAULT_TURN_MS, expectedTurnMs, projectTurnEta, recordTurnDuration } from './turn-eta'

describe('turn ETA projection', () => {
  beforeEach(() => window.localStorage.clear())

  it('starts from the one-minute prior before any turn has finished', () => {
    expect(expectedTurnMs('gpt-5')).toBe(DEFAULT_TURN_MS)
  })

  it('uses the median of finished turns, per model once it has three', () => {
    recordTurnDuration(10_000, 'fast-model')
    recordTurnDuration(20_000, 'fast-model')
    // Two samples: not enough for the model's own basis, so all models count.
    recordTurnDuration(300_000, 'slow-model')
    expect(expectedTurnMs('fast-model')).toBe(20_000)

    recordTurnDuration(30_000, 'fast-model')
    expect(expectedTurnMs('fast-model')).toBe(20_000)
    // An unseen model falls back to every model's median.
    expect(expectedTurnMs('other')).toBe(25_000)
  })

  it('ignores sub-second and runaway turns', () => {
    recordTurnDuration(500)
    recordTurnDuration(7 * 3_600_000)
    expect(expectedTurnMs()).toBe(DEFAULT_TURN_MS)
  })

  it('counts down, holds still for roadblocks, and reports an overrun', () => {
    expect(projectTurnEta(0, 20_000, 60_000)).toEqual({ finishAt: 60_000, kind: 'remaining', ms: 40_000 })
    // 15s stuck on an approval: the finish moves 15s later.
    expect(projectTurnEta(0, 20_000, 60_000, 15_000)).toEqual({ finishAt: 75_000, kind: 'remaining', ms: 55_000 })
    expect(projectTurnEta(0, 90_000, 60_000)).toEqual({ kind: 'overdue', ms: 90_000 })
  })
})
