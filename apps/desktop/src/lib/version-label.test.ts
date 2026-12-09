import { describe, expect, it } from 'vitest'

import { badgeVersion, sameVersionLine, shortVersion } from './version-label'

describe('shortVersion', () => {
  it('keeps the distance past the release and drops the commit', (): void => {
    expect(shortVersion('0.21.5+1913.gf83a9e9')).toBe('0.21.5+1913')
    expect(shortVersion('v0.21.5+1913.gf83a9e9.dirty')).toBe('0.21.5+1913')
    expect(shortVersion('0.21.5+1913')).toBe('0.21.5+1913')
    expect(shortVersion('0.21.5')).toBe('0.21.5')
  })

  it('says `+0`, never a sha, when the build sits on its own release', (): void => {
    expect(shortVersion('1.0.0+0.g386e9b8')).toBe('1.0.0+0')
    expect(shortVersion('1.0.0+0.g386e9b8.dirty')).toBe('1.0.0+0')
    expect(shortVersion('1.0.0')).toBe('1.0.0')
  })

  it('has no label that is a bare sha', (): void => {
    expect(shortVersion('v1.0.1+1.g8421f31')).toBe('1.0.1+1')
    expect(shortVersion('git.386e9b8')).toBe('+0')
    expect(shortVersion('git.386e9b8.dirty')).toBe('+0')
  })
})

describe('badgeVersion', () => {
  it('folds the commits since the release into the patch', (): void => {
    expect(badgeVersion('1.0.0+3.g386e9b8')).toBe('1.0.3')
    expect(badgeVersion('v1.0.1+2.g8421f31.dirty')).toBe('1.0.3')
    expect(badgeVersion('1.0.0+3')).toBe('1.0.3')
  })

  it('reads a build on its own tag exactly as tagged', (): void => {
    expect(badgeVersion('1.0.1+0.g386e9b8')).toBe('1.0.1')
    expect(badgeVersion('1.0.1+0')).toBe('1.0.1')
    expect(badgeVersion('1.0.1')).toBe('1.0.1')
  })

  it('moves one patch per update', (): void => {
    expect(badgeVersion('1.0.0+4')).toBe('1.0.4')
  })

  it('keeps `+0` when there is no release in front of it', (): void => {
    expect(badgeVersion('git.386e9b8')).toBe('+0')
  })
})

describe('sameVersionLine', () => {
  it('recognises build and channel metadata for the same release', (): void => {
    expect(sameVersionLine('0.22.0', '0.22.0+19.gabcdef12')).toBe(true)
    expect(sameVersionLine('0.22.0 (stable #4, abcdef12)', '0.22.0+19.gabcdef12')).toBe(true)
    expect(sameVersionLine('v0.22.0', '0.22.0')).toBe(true)
  })

  it('tells different releases and missing values apart', (): void => {
    expect(sameVersionLine('0.22.0', '0.25.0')).toBe(false)
    expect(sameVersionLine(undefined, '0.22.0')).toBe(false)
    expect(sameVersionLine('0.22.0', '')).toBe(false)
  })
})
