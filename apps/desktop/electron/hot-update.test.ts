import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createBundleSkewChecker } from './bundle-skew'
import {
  activateLiveRendererSlot,
  classifyHotUpdateTier,
  type HotUpdateGitRunner,
  isStaleLocalProfileRoute,
  liveUiRoot,
  MAX_LIVE_SLOTS,
  pruneLiveRendererSlots,
  readLiveRendererSlot,
  resolveLiveRendererSlot,
  runHotCheckoutUpdate,
  updateCheckoutInstallStamp
} from './hot-update'

const tempRoots: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempRoots.push(dir)

  return dir
}

function writeCompleteRendererBundle(slotDir: string, entryName: string = 'assets/index-abc.js'): string {
  mkdirSync(path.join(slotDir, 'assets'), { recursive: true })
  const indexHtml = path.join(slotDir, 'index.html')
  writeFileSync(
    indexHtml,
    `<!doctype html><html><head><script type="module" src="./${entryName}"></script></head><body></body></html>`,
    'utf8'
  )
  writeFileSync(path.join(slotDir, entryName), 'console.log("ok")\n', 'utf8')

  return indexHtml
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()

    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('classifyHotUpdateTier', () => {
  it('classifies Python-only changes as backend-only with backend restart', () => {
    expect(classifyHotUpdateTier(['gateway/run.py', 'agent/core.py', 'hermes_cli/main.py'])).toEqual({
      tier: 'backend-only',
      needsBackendRestart: true,
      needsRendererRebuild: false
    })
  })

  it('classifies docs/test-only changes as backend-only without restarting backend', () => {
    expect(classifyHotUpdateTier(['docs/updater.md', 'tests/gateway/test_telegram_auto.py'])).toEqual({
      tier: 'backend-only',
      needsBackendRestart: false,
      needsRendererRebuild: false
    })
  })

  it('classifies renderer-only changes without backend changes', () => {
    expect(
      classifyHotUpdateTier([
        'apps/desktop/src/app/chat/message-stream.tsx',
        'apps/desktop/public/icon.png',
        'apps/shared/src/types.ts'
      ])
    ).toEqual({
      tier: 'renderer-only',
      needsBackendRestart: false,
      needsRendererRebuild: true
    })
  })

  it('marks mixed renderer + Python changes as renderer-only with backend restart', () => {
    expect(
      classifyHotUpdateTier(['apps/desktop/src/store/updates.ts', 'gateway/telegram_auto.py'])
    ).toEqual({
      tier: 'renderer-only',
      needsBackendRestart: true,
      needsRendererRebuild: true
    })
  })

  it.each([
    ['apps/desktop/electron/main.ts'],
    ['apps/desktop/package.json'],
    ['pnpm-lock.yaml'],
    ['pyproject.toml'],
    ['scripts/desktop-update/windows.ps1'],
    ['apps/desktop/scripts/build.mjs'],
    ['apps/desktop/vite.config.ts']
  ])('forces full-restart when %s changes', file => {
    expect(classifyHotUpdateTier(['apps/desktop/src/store/updates.ts', file])).toEqual({
      tier: 'full-restart',
      needsBackendRestart: true,
      needsRendererRebuild: true
    })
  })
})

describe('live renderer slot management', () => {
  it('activates valid slots, rejects mismatched base stamps, and auto-prunes old slots', () => {
    const hermesHome = makeTempDir('hermes-live-')
    const liveRoot = liveUiRoot(hermesHome)
    const cacheDir = path.join(liveRoot, '.vite-cache')
    mkdirSync(cacheDir, { recursive: true })
    writeFileSync(path.join(cacheDir, 'deps.json'), '{}', 'utf8')

    const slot1 = path.join(liveRoot, '1111111111-1')
    const slot2 = path.join(liveRoot, '2222222222-2')
    const slot3 = path.join(liveRoot, '3333333333-3')

    writeCompleteRendererBundle(slot1)
    activateLiveRendererSlot(liveRoot, slot1, '1111111111', 'base-sha')
    utimesSync(slot1, new Date(1_000_000), new Date(1_000_000))

    writeCompleteRendererBundle(slot2)
    activateLiveRendererSlot(liveRoot, slot2, '2222222222', 'base-sha')
    utimesSync(slot2, new Date(2_000_000), new Date(2_000_000))

    writeCompleteRendererBundle(slot3)
    const active = activateLiveRendererSlot(liveRoot, slot3, '3333333333', 'base-sha')

    expect(active.slotName).toBe('3333333333-3')
    expect(MAX_LIVE_SLOTS).toBe(2)
    expect(existsSync(slot3)).toBe(true)
    expect(existsSync(slot2)).toBe(true)
    expect(existsSync(slot1)).toBe(false)
    expect(existsSync(cacheDir)).toBe(true)

    expect(resolveLiveRendererSlot(liveRoot, 'base-sha')?.commit).toBe('3333333333')
    expect(resolveLiveRendererSlot(liveRoot, 'newer-binary-sha')).toBeNull()
  })

  it('rejects torn slots without overwriting the previous valid pointer', () => {
    const hermesHome = makeTempDir('hermes-torn-')
    const liveRoot = liveUiRoot(hermesHome)
    const goodSlot = path.join(liveRoot, 'aaaa-1')
    const tornSlot = path.join(liveRoot, 'bbbb-2')

    writeCompleteRendererBundle(goodSlot)
    activateLiveRendererSlot(liveRoot, goodSlot, 'aaaa', 'base-sha')

    mkdirSync(tornSlot, { recursive: true })
    writeFileSync(
      path.join(tornSlot, 'index.html'),
      '<!doctype html><html><head><script type="module" src="./assets/missing.js"></script></head></html>',
      'utf8'
    )

    expect(() => activateLiveRendererSlot(liveRoot, tornSlot, 'bbbb', 'base-sha')).toThrow(/Incomplete renderer bundle/)
    expect(readLiveRendererSlot(liveRoot)?.commit).toBe('aaaa')
  })

  it('ignores path traversal in current.json', () => {
    const hermesHome = makeTempDir('hermes-traversal-')
    const liveRoot = liveUiRoot(hermesHome)
    const outsideSlot = path.join(hermesHome, 'outside-slot')
    const outsideIndex = writeCompleteRendererBundle(outsideSlot)

    mkdirSync(liveRoot, { recursive: true })
    writeFileSync(
      path.join(liveRoot, 'current.json'),
      JSON.stringify({
        commit: 'bad',
        baseStampCommit: 'base-sha',
        slotName: 'outside',
        index: outsideIndex,
        builtAt: new Date().toISOString()
      }),
      'utf8'
    )

    expect(resolveLiveRendererSlot(liveRoot, 'base-sha')).toBeNull()
    pruneLiveRendererSlots(liveRoot, 'none', 2)
  })
})

describe('runHotCheckoutUpdate', () => {
  function setupRepo(initialSha: string): { updateRoot: string; hermesHome: string } {
    const updateRoot = makeTempDir('hermes-repo-')
    const hermesHome = makeTempDir('hermes-home-')
    writeFileSync(
      path.join(updateRoot, 'install-stamp.json'),
      JSON.stringify({ commit: initialSha, branch: 'claude/badge-version', source: 'git' }, null, 2),
      'utf8'
    )

    return { updateRoot, hermesHome }
  }

  function makeGitStub(opts: {
    dirty?: boolean
    beforeSha: string
    targetSha: string
    changedFiles: string[]
    fastForward?: boolean
  }): HotUpdateGitRunner {
    return vi.fn(async (args: string[]) => {
      const cmd = args.join(' ')

      if (cmd === 'status --porcelain') {
        return { code: 0, stdout: opts.dirty ? ' M dirty.ts\n' : '', stderr: '' }
      }

      if (cmd === 'rev-parse HEAD') {
        return { code: 0, stdout: `${opts.beforeSha}\n`, stderr: '' }
      }

      if (args[0] === 'fetch') {
        return { code: 0, stdout: '', stderr: '' }
      }

      if (args[0] === 'rev-parse' && args[1]?.startsWith('origin/')) {
        return { code: 0, stdout: `${opts.targetSha}\n`, stderr: '' }
      }

      if (args[0] === 'merge-base') {
        return { code: opts.fastForward === false ? 1 : 0, stdout: '', stderr: '' }
      }

      if (args[0] === 'diff') {
        return { code: 0, stdout: `${opts.changedFiles.join('\n')}\n`, stderr: '' }
      }

      if (args[0] === 'merge' || args[0] === 'reset') {
        return { code: 0, stdout: '', stderr: '' }
      }

      return { code: 0, stdout: '', stderr: '' }
    })
  }

  it('applies Tier 1 backend-only updates without building UI or quitting', async () => {
    const { updateRoot, hermesHome } = setupRepo('1111111111')
    const stopBackendsForUpdate = vi.fn(async () => {})
    const startHermes = vi.fn(async () => {})
    const reloadRendererWindows = vi.fn()
    const buildRenderer = vi.fn(async () => {})
    const onHotStampUpdated = vi.fn()

    const result = await runHotCheckoutUpdate({
      updateRoot,
      hermesHome,
      baseStampCommit: '1111111111',
      status: { supported: true, branch: 'claude/badge-version', updateAvailable: true },
      runGit: makeGitStub({
        beforeSha: '1111111111',
        targetSha: '2222222222',
        changedFiles: ['gateway/telegram_auto.py']
      }),
      emitUpdateProgress: vi.fn(),
      rememberLog: vi.fn(),
      stopBackendsForUpdate,
      startHermes,
      reloadRendererWindows,
      onHotStampUpdated,
      buildRenderer,
      reloadDelayMs: 0
    })

    expect(result).toMatchObject({
      ok: true,
      handedOff: false,
      hotApplied: true,
      hotTier: 'backend-only'
    })
    expect(buildRenderer).not.toHaveBeenCalled()
    expect(reloadRendererWindows).not.toHaveBeenCalled()
    expect(stopBackendsForUpdate).toHaveBeenCalledTimes(1)
    expect(startHermes).toHaveBeenCalledTimes(1)
    expect(onHotStampUpdated).toHaveBeenCalledWith('2222222222', null)

    const updatedStamp = JSON.parse(readFileSync(path.join(updateRoot, 'install-stamp.json'), 'utf8')) as {
      commit: string
    }
    expect(updatedStamp.commit).toBe('2222222222')
  })

  it('applies Tier 2 UI-only updates into a validated slot and reloads windows without restarting backend', async () => {
    const { updateRoot, hermesHome } = setupRepo('1111111111')
    const stopBackendsForUpdate = vi.fn(async () => {})
    const startHermes = vi.fn(async () => {})
    const reloadRendererWindows = vi.fn()
    const onHotStampUpdated = vi.fn()

    const result = await runHotCheckoutUpdate({
      updateRoot,
      hermesHome,
      baseStampCommit: '1111111111',
      status: { supported: true, branch: 'claude/badge-version', updateAvailable: true },
      runGit: makeGitStub({
        beforeSha: '1111111111',
        targetSha: '3333333333',
        changedFiles: ['apps/desktop/src/app/chat/message-stream.tsx']
      }),
      emitUpdateProgress: vi.fn(),
      rememberLog: vi.fn(),
      stopBackendsForUpdate,
      startHermes,
      reloadRendererWindows,
      onHotStampUpdated,
      buildRenderer: async ({ outDir }) => {
        writeCompleteRendererBundle(outDir)
      },
      reloadDelayMs: 0
    })

    expect(result).toMatchObject({
      ok: true,
      handedOff: false,
      hotApplied: true,
      hotTier: 'renderer-only'
    })
    expect(stopBackendsForUpdate).not.toHaveBeenCalled()
    expect(startHermes).not.toHaveBeenCalled()
    expect(reloadRendererWindows).toHaveBeenCalledTimes(1)
    const reloadedIndex = reloadRendererWindows.mock.calls[0]?.[0] as string
    expect(reloadedIndex).toContain('desktop-live-ui')
    expect(existsSync(reloadedIndex)).toBe(true)
    expect(onHotStampUpdated).toHaveBeenCalledWith('3333333333', expect.objectContaining({ commit: '3333333333' }))
  })

  it('falls back to Tier 3 standard updater on Electron main changes or dirty checkout, and rolls back failed UI builds', async () => {
    const { updateRoot, hermesHome } = setupRepo('1111111111')

    const electronChange = await runHotCheckoutUpdate({
      updateRoot,
      hermesHome,
      baseStampCommit: '1111111111',
      status: { supported: true, branch: 'claude/badge-version', updateAvailable: true },
      runGit: makeGitStub({
        beforeSha: '1111111111',
        targetSha: '4444444444',
        changedFiles: ['apps/desktop/electron/main.ts']
      }),
      emitUpdateProgress: vi.fn(),
      rememberLog: vi.fn(),
      stopBackendsForUpdate: vi.fn(async () => {}),
      startHermes: vi.fn(async () => {}),
      reloadRendererWindows: vi.fn(),
      reloadDelayMs: 0
    })
    expect(electronChange).toBeNull()

    const dirtyCheckout = await runHotCheckoutUpdate({
      updateRoot,
      hermesHome,
      baseStampCommit: '1111111111',
      status: { supported: true, branch: 'claude/badge-version', updateAvailable: true },
      runGit: makeGitStub({
        dirty: true,
        beforeSha: '1111111111',
        targetSha: '4444444444',
        changedFiles: ['apps/desktop/src/foo.ts']
      }),
      emitUpdateProgress: vi.fn(),
      rememberLog: vi.fn(),
      stopBackendsForUpdate: vi.fn(async () => {}),
      startHermes: vi.fn(async () => {}),
      reloadRendererWindows: vi.fn(),
      reloadDelayMs: 0
    })
    expect(dirtyCheckout).toBeNull()

    const rollbackGit = makeGitStub({
      beforeSha: '1111111111',
      targetSha: '5555555555',
      changedFiles: ['apps/desktop/src/foo.ts']
    })

    const failedBuild = await runHotCheckoutUpdate({
      updateRoot,
      hermesHome,
      baseStampCommit: '1111111111',
      status: { supported: true, branch: 'claude/badge-version', updateAvailable: true },
      runGit: rollbackGit,
      emitUpdateProgress: vi.fn(),
      rememberLog: vi.fn(),
      stopBackendsForUpdate: vi.fn(async () => {}),
      startHermes: vi.fn(async () => {}),
      reloadRendererWindows: vi.fn(),
      buildRenderer: async () => {
        throw new Error('vite blew up')
      },
      reloadDelayMs: 0
    })

    expect(failedBuild).toBeNull()
    expect(rollbackGit).toHaveBeenCalledWith(['reset', '--hard', '1111111111'], expect.anything())
  })
})

describe('updateCheckoutInstallStamp + createBundleSkewChecker dynamic getter', () => {
  it('invalidates cached bundle-skew result when hot-update bumps the live stamp commit', async () => {
    const repoRoot = makeTempDir('hermes-skew-')
    writeFileSync(path.join(repoRoot, 'install-stamp.json'), JSON.stringify({ commit: 'old-sha' }), 'utf8')
    expect(updateCheckoutInstallStamp(repoRoot, 'new-sha')).toBe(true)

    let currentCommit = 'old-sha'
    const runGit = vi.fn(async (args: string[]) => {
      if (args[0] === 'ls-tree') {
        return { code: 0, stdout: args[1] === 'HEAD' ? 'blob-a' : 'blob-b', stderr: '' }
      }

      if (args[0] === 'rev-list') {
        return { code: 0, stdout: currentCommit === 'old-sha' ? '2\n' : '0\n', stderr: '' }
      }

      return { code: 0, stdout: '', stderr: '' }
    })

    const check = createBundleSkewChecker(
      () => ({ commit: currentCommit, source: 'git' }),
      runGit,
      { isUpdating: () => false, now: () => 1_000 }
    )

    const first = await check(repoRoot)
    expect(first.outOfSync).toBe(true)

    currentCommit = 'new-sha'
    const second = await check(repoRoot)
    expect(second.outOfSync).toBe(false)
    expect(second.desktopCommitsBehind).toBe(0)
  })
})

describe('isStaleLocalProfileRoute', () => {
  it('flags missing local non-default profiles while keeping existing, default, and remote routes', () => {
    const exists = (name: string) => name === 'work'

    expect(isStaleLocalProfileRoute({ connectionId: 'local', profile: 'genghis' }, exists)).toBe(true)
    expect(isStaleLocalProfileRoute({ connectionId: null, profile: 'genghis' }, exists)).toBe(true)
    expect(isStaleLocalProfileRoute({ connectionId: 'local', profile: 'work' }, exists)).toBe(false)
    expect(isStaleLocalProfileRoute({ connectionId: 'local', profile: 'default' }, exists)).toBe(false)
    expect(isStaleLocalProfileRoute({ connectionId: 'ssh-box', profile: 'genghis' }, exists)).toBe(false)
    expect(isStaleLocalProfileRoute(null, exists)).toBe(false)
  })
})
