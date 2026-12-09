import { describe, expect, it } from 'vitest'

import { sameVersionLine, shortVersion } from './version-label'

describe('shortVersion', () => {
  it('folds the commits since the release into the patch and drops the commit', (): void => {
    expect(shortVersion('0.21.5+1913.gf83a9e9')).toBe('0.21.1918')
    expect(shortVersion('v0.21.5+1913.gf83a9e9.dirty')).toBe('0.21.1918')
    expect(shortVersion('1.0.1+22')).toBe('1.0.23')
    expect(shortVersion('1.0.0+3.g386e9b8')).toBe('1.0.3')
  })

  it('reads a build on its own tag exactly as tagged', (): void => {
    expect(shortVersion('1.0.0+0.g386e9b8')).toBe('1.0.0')
    expect(shortVersion('1.0.0+0.g386e9b8.dirty')).toBe('1.0.0')
    expect(shortVersion('1.0.0+0')).toBe('1.0.0')
    expect(shortVersion('1.0.0')).toBe('1.0.0')
  })

  it('adds one per change', (): void => {
    expect(shortVersion('1.0.0+24')).toBe('1.0.24')
    expect(shortVersion('1.0.0+25')).toBe('1.0.25')
  })

  it('leaves an already-folded label alone', (): void => {
    expect(shortVersion('1.0.24')).toBe('1.0.24')
  })

  it('has no label that is a bare sha', (): void => {
    expect(shortVersion('git.386e9b8')).toBe('+0')
    expect(shortVersion('git.386e9b8.dirty')).toBe('+0')
  })
})

describe('sameVersionLine', () => {
  it('recognises build and channel metadata for the same release', (): void => {
    expect(sameVersionLine('0.22.19', '0.22.0+19.gabcdef12')).toBe(true)
    expect(sameVersionLine('0.22.0 (stable #4, abcdef12)', '0.22.0+0.gabcdef12')).toBe(true)
    expect(sameVersionLine('v0.22.0', '0.22.0')).toBe(true)
  })

  it('tells different releases and missing values apart', (): void => {
    expect(sameVersionLine('0.22.0', '0.25.0')).toBe(false)
    // 19 commits past a release is a different version from the release itself.
    expect(sameVersionLine('0.22.0', '0.22.0+19.gabcdef12')).toBe(false)
    expect(sameVersionLine(undefined, '0.22.0')).toBe(false)
    expect(sameVersionLine('0.22.0', '')).toBe(false)
  })
})
