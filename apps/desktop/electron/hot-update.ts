import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { promisify } from 'node:util'

import { missingRendererAssets, presentRendererIndexes } from './renderer-bundle'
import type { UpdaterApplyResultWire, UpdaterStatusWire } from './updater'
import { sourceUpdateEnvironment } from './updater/checkout-source'
import { hiddenWindowsChildOptions } from './windows-child-options'

const execFileAsync = promisify(execFile)

export type HotUpdateTier = 'backend-only' | 'renderer-only' | 'full-restart'

export interface HotUpdateClassification {
  tier: HotUpdateTier
  needsBackendRestart: boolean
  needsRendererRebuild: boolean
}

export interface LiveRendererSlot {
  commit: string
  baseStampCommit: string | null
  slotName: string
  index: string
  builtAt: string
}

export interface GitCommandResult {
  code: number | null
  stdout: string
  stderr: string
}

export type HotUpdateGitRunner = (
  args: string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }
) => Promise<GitCommandResult>

export type HotUpdateRendererBuilder = (opts: {
  updateRoot: string
  outDir: string
  cacheDir: string
  hermesHome: string
}) => Promise<void>

export interface HotCheckoutUpdateDeps {
  updateRoot: string
  hermesHome: string
  baseStampCommit: string | null
  status: UpdaterStatusWire
  runGit: HotUpdateGitRunner
  emitUpdateProgress: (payload: { stage: string; message: string; percent: number | null }) => void
  rememberLog: (chunk: unknown) => void
  stopBackendsForUpdate: () => Promise<void>
  startHermes: () => Promise<unknown>
  reloadRendererWindows: (indexHtmlPath: string) => void
  onHotStampUpdated?: (newCommit: string, activeSlot: LiveRendererSlot | null) => void
  buildRenderer?: HotUpdateRendererBuilder
  reloadDelayMs?: number
}

export const LIVE_UI_DIRNAME = 'desktop-live-ui'
export const MAX_LIVE_SLOTS = 2
const CURRENT_POINTER_FILE = 'current.json'
const VITE_CACHE_DIR = '.vite-cache'

const FULL_RESTART_PREFIXES = [
  'apps/desktop/electron/',
  'apps/desktop/scripts/',
  'apps/desktop/assets/',
  'pm/',
  'scripts/desktop-update/',
  'scripts/build/'
] as const

const FULL_RESTART_EXACT = new Set([
  'apps/desktop/package.json',
  'apps/shared/package.json',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'pyproject.toml',
  'uv.lock'
])

const FULL_RESTART_PATTERNS = [
  /^apps\/desktop\/vite\.config\./,
  /^apps\/desktop\/electron-builder/,
  /^apps\/desktop\/tsconfig/,
  /^requirements[^/]*\.txt$/
]

const RENDERER_PREFIXES = [
  'apps/desktop/src/',
  'apps/desktop/public/',
  'apps/shared/src/'
] as const

const RENDERER_EXACT = new Set(['apps/desktop/index.html'])

function normalizeRepoPath(filePath: string): string {
  return filePath.trim().replaceAll('\\', '/').replace(/^\.\//, '')
}

function isNonRuntimeFile(relPath: string): boolean {
  return (
    relPath.startsWith('docs/') ||
    relPath.startsWith('tests/') ||
    relPath.endsWith('.md') ||
    relPath.startsWith('apps/desktop/docs/')
  )
}

/**
 * Classifies changed files between two commits into:
 * - `'full-restart'` when Electron main/preload, packaging, native build scripts, or lockfiles changed
 * - `'renderer-only'` when UI/shared TS/CSS assets changed (optionally paired with backend restart)
 * - `'backend-only'` when only Python/CLI/docs/tests changed
 */
export function classifyHotUpdateTier(changedFiles: readonly string[]): HotUpdateClassification {
  let needsBackendRestart = false
  let needsRendererRebuild = false

  for (const raw of changedFiles) {
    const file = normalizeRepoPath(raw)

    if (!file) {
      continue
    }

    if (
      FULL_RESTART_EXACT.has(file) ||
      FULL_RESTART_PREFIXES.some(prefix => file.startsWith(prefix)) ||
      FULL_RESTART_PATTERNS.some(pattern => pattern.test(file))
    ) {
      return {
        tier: 'full-restart',
        needsBackendRestart: true,
        needsRendererRebuild: true
      }
    }

    if (RENDERER_EXACT.has(file) || RENDERER_PREFIXES.some(prefix => file.startsWith(prefix))) {
      needsRendererRebuild = true

      continue
    }

    if (file.startsWith('apps/desktop/') || file.startsWith('apps/shared/') || isNonRuntimeFile(file)) {
      continue
    }

    needsBackendRestart = true
  }

  if (needsRendererRebuild) {
    return {
      tier: 'renderer-only',
      needsBackendRestart,
      needsRendererRebuild: true
    }
  }

  return {
    tier: 'backend-only',
    needsBackendRestart,
    needsRendererRebuild: false
  }
}

export function liveUiRoot(hermesHome: string): string {
  return path.join(hermesHome, LIVE_UI_DIRNAME)
}

/**
 * True when a window's remembered route targets a non-default local profile whose
 * profile directory no longer exists on disk (so reloading or retrying must fall back
 * cleanly to `default` instead of getting trapped failing ticket mints).
 */
export function isStaleLocalProfileRoute(
  route: { connectionId?: string | null; profile?: string | null } | null | undefined,
  localProfileExists: (profileName: string) => boolean
): boolean {
  if (!route) {
    return false
  }

  if (route.connectionId && route.connectionId !== 'local') {
    return false
  }

  const profile = typeof route.profile === 'string' ? route.profile.trim() : ''

  if (!profile || profile === 'default') {
    return false
  }

  return !localProfileExists(profile)
}

function isPathInside(parentDir: string, candidatePath: string): boolean {
  const parent = path.resolve(parentDir)
  const candidate = path.resolve(candidatePath)
  const rel = path.relative(parent, candidate)

  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function hasCompleteRendererBundle(indexPath: string): boolean {
  if (presentRendererIndexes([indexPath]).length !== 1) {
    return false
  }

  return missingRendererAssets(indexPath).length === 0
}

/** Reads `<liveRoot>/current.json` without verifying assets on disk. */
export function readLiveRendererSlot(liveRoot: string): LiveRendererSlot | null {
  try {
    const raw = readFileSync(path.join(liveRoot, CURRENT_POINTER_FILE), 'utf8')
    const parsed = JSON.parse(raw) as Partial<LiveRendererSlot> | null

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.commit !== 'string' ||
      !parsed.commit ||
      typeof parsed.slotName !== 'string' ||
      !parsed.slotName ||
      typeof parsed.index !== 'string' ||
      !parsed.index ||
      typeof parsed.builtAt !== 'string'
    ) {
      return null
    }

    const baseStampCommit =
      parsed.baseStampCommit === null || typeof parsed.baseStampCommit === 'string'
        ? parsed.baseStampCommit
        : null

    return {
      commit: parsed.commit,
      baseStampCommit,
      slotName: parsed.slotName,
      index: parsed.index,
      builtAt: parsed.builtAt
    }
  } catch {
    return null
  }
}

/**
 * Returns the active hot-built renderer slot if its base binary stamp matches
 * `currentBaseStampCommit` and every module/chunk referenced by its `index.html` exists.
 */
export function resolveLiveRendererSlot(
  liveRoot: string,
  currentBaseStampCommit: string | null
): LiveRendererSlot | null {
  const slot = readLiveRendererSlot(liveRoot)

  if (!slot) {
    return null
  }

  if (slot.baseStampCommit !== currentBaseStampCommit) {
    return null
  }

  if (!isPathInside(liveRoot, slot.index)) {
    return null
  }

  if (!hasCompleteRendererBundle(slot.index)) {
    return null
  }

  return slot
}

/**
 * Deletes older live UI slot directories beyond `maxKeep`, never deleting
 * `activeSlotName`, `current.json`, or `.vite-cache`.
 */
export function pruneLiveRendererSlots(
  liveRoot: string,
  activeSlotName: string,
  maxKeep: number = MAX_LIVE_SLOTS
): void {
  let entries: string[]

  try {
    entries = readdirSync(liveRoot)
  } catch {
    return
  }

  const slotDirs: Array<{ name: string; mtimeMs: number }> = []

  for (const name of entries) {
    if (name === activeSlotName || name === CURRENT_POINTER_FILE || name === VITE_CACHE_DIR) {
      continue
    }

    const fullPath = path.join(liveRoot, name)

    try {
      const stat = statSync(fullPath)

      if (stat.isDirectory()) {
        slotDirs.push({ name, mtimeMs: stat.mtimeMs })
      }
    } catch {
      // Ignore vanishing entries while pruning
    }
  }

  slotDirs.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const keepOthers = Math.max(0, maxKeep - 1)

  for (const stale of slotDirs.slice(keepOthers)) {
    try {
      rmSync(path.join(liveRoot, stale.name), { recursive: true, force: true })
    } catch {
      // Best-effort cleanup; Windows locks are cleaned up on a later pass
    }
  }
}

function writeFileAtomic(filePath: string, content: string): void {
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
  writeFileSync(tmpPath, content, 'utf8')
  renameSync(tmpPath, filePath)
}

/**
 * Verifies a freshly built renderer slot has all assets on disk, atomically updates
 * `<liveRoot>/current.json`, and prunes older slot folders.
 */
export function activateLiveRendererSlot(
  liveRoot: string,
  slotDir: string,
  commit: string,
  baseStampCommit: string | null
): LiveRendererSlot {
  const resolvedRoot = path.resolve(liveRoot)
  const resolvedSlot = path.resolve(slotDir)
  const index = path.join(resolvedSlot, 'index.html')

  if (!isPathInside(resolvedRoot, resolvedSlot)) {
    throw new Error(`Live slot directory ${resolvedSlot} must live inside ${resolvedRoot}`)
  }

  if (!hasCompleteRendererBundle(index)) {
    throw new Error(`Incomplete renderer bundle at ${index}`)
  }

  const slot: LiveRendererSlot = {
    commit,
    baseStampCommit,
    slotName: path.basename(resolvedSlot),
    index,
    builtAt: new Date().toISOString()
  }

  mkdirSync(resolvedRoot, { recursive: true })
  writeFileAtomic(path.join(resolvedRoot, CURRENT_POINTER_FILE), `${JSON.stringify(slot, null, 2)}\n`)
  pruneLiveRendererSlots(resolvedRoot, slot.slotName, MAX_LIVE_SLOTS)

  return slot
}

/** Updates `<updateRoot>/install-stamp.json` in place so boot and version checks agree. */
export function updateCheckoutInstallStamp(updateRoot: string, newCommit: string): boolean {
  const stampPath = path.join(updateRoot, 'install-stamp.json')

  if (!existsSync(stampPath)) {
    return false
  }

  try {
    const raw = readFileSync(stampPath, 'utf8')
    const parsed = JSON.parse(raw) as Record<string, unknown>

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return false
    }

    const updated: Record<string, unknown> = {
      ...parsed,
      commit: newCommit,
      dirty: false,
      hotUpdatedAt: new Date().toISOString()
    }

    writeFileAtomic(stampPath, `${JSON.stringify(updated, null, 2)}\n`)

    return true
  } catch {
    return false
  }
}

function findExecutableOnPath(commandName: string, pathValue: string | undefined): string | null {
  if (!pathValue) {
    return null
  }

  const candidates =
    process.platform === 'win32'
      ? [commandName, `${commandName}.exe`, `${commandName}.cmd`]
      : [commandName]

  for (const entry of pathValue.split(path.delimiter)) {
    if (!entry) {
      continue
    }

    for (const candidate of candidates) {
      const fullPath = path.join(entry, candidate)

      if (existsSync(fullPath)) {
        return fullPath
      }
    }
  }

  return null
}

/** Default Vite renderer builder using Hermes's managed Node runtime (no console window). */
export async function defaultBuildRendererLive(opts: {
  updateRoot: string
  outDir: string
  cacheDir: string
  hermesHome: string
}): Promise<void> {
  const env = await sourceUpdateEnvironment(opts.updateRoot, opts.hermesHome)
  const scriptPath = path.join(opts.updateRoot, 'apps', 'desktop', 'scripts', 'build-renderer-live.mjs')

  if (!existsSync(scriptPath)) {
    throw new Error(`Missing build script: ${scriptPath}`)
  }

  const nodeBin = findExecutableOnPath('node', env.PATH ?? env.Path)
  const command = nodeBin ?? process.execPath
  const runEnv: NodeJS.ProcessEnv = nodeBin ? env : { ...env, ELECTRON_RUN_AS_NODE: '1' }

  mkdirSync(opts.outDir, { recursive: true })
  mkdirSync(opts.cacheDir, { recursive: true })

  await execFileAsync(
    command,
    [scriptPath, '--source', opts.updateRoot, '--out', opts.outDir, '--cache', opts.cacheDir],
    {
      cwd: opts.updateRoot,
      env: runEnv,
      timeout: 120_000,
      maxBuffer: 1024 * 1024 * 4,
      ...hiddenWindowsChildOptions(process.platform === 'win32')
    }
  )
}

function buildHotGitEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    LEFTHOOK: '0'
  }
}

/**
 * Attempts a Tier 1 (backend-only) or Tier 2 (UI hot-swap) update without closing Desktop.
 * Returns `null` whenever a Tier 3 full restart is required or any step cannot complete safely,
 * allowing the standard checkout updater to handle the update instead.
 */
export async function runHotCheckoutUpdate(
  deps: HotCheckoutUpdateDeps
): Promise<UpdaterApplyResultWire | null> {
  const { updateRoot, hermesHome, status, runGit } = deps

  if (status.channel) {
    deps.rememberLog(`[hot-update] channel update (${status.channel}); using standard updater`)

    return null
  }

  const branch = status.branch?.trim()

  if (!branch || branch === 'HEAD') {
    deps.rememberLog('[hot-update] detached or missing branch; using standard updater')

    return null
  }

  const gitEnv = buildHotGitEnv()
  const statusResult = await runGit(['status', '--porcelain'], {
    cwd: updateRoot,
    env: gitEnv,
    timeoutMs: 10_000
  })

  if (statusResult.code !== 0 || statusResult.stdout.trim() !== '') {
    deps.rememberLog('[hot-update] working tree is dirty or unreadable; using standard updater')

    return null
  }

  const beforeResult = await runGit(['rev-parse', 'HEAD'], {
    cwd: updateRoot,
    env: gitEnv,
    timeoutMs: 10_000
  })
  const beforeSha = beforeResult.stdout.trim()

  if (beforeResult.code !== 0 || !beforeSha) {
    deps.rememberLog('[hot-update] could not read current HEAD commit; using standard updater')

    return null
  }

  deps.emitUpdateProgress({
    stage: 'fetch',
    message: 'Checking incoming changes…',
    percent: 12
  })

  const fetchResult = await runGit(['fetch', '--no-tags', 'origin', branch], {
    cwd: updateRoot,
    env: gitEnv,
    timeoutMs: 25_000
  })

  if (fetchResult.code !== 0) {
    deps.rememberLog(`[hot-update] git fetch failed (${fetchResult.code}); falling back to standard updater`)

    return null
  }

  const targetResult = await runGit(['rev-parse', `origin/${branch}`], {
    cwd: updateRoot,
    env: gitEnv,
    timeoutMs: 10_000
  })
  const targetSha = targetResult.stdout.trim()

  if (targetResult.code !== 0 || !targetSha) {
    deps.rememberLog(`[hot-update] could not resolve origin/${branch}; using standard updater`)

    return null
  }

  if (beforeSha === targetSha) {
    deps.emitUpdateProgress({
      stage: 'done',
      message: 'Hermes is already up to date.',
      percent: 100
    })

    return {
      ok: true,
      handedOff: false,
      hotApplied: true,
      hotTier: 'backend-only',
      updateAvailable: false,
      message: 'Hermes is already up to date.'
    }
  }

  const ancestorResult = await runGit(['merge-base', '--is-ancestor', beforeSha, targetSha], {
    cwd: updateRoot,
    env: gitEnv,
    timeoutMs: 10_000
  })

  if (ancestorResult.code !== 0) {
    deps.rememberLog('[hot-update] incoming commit is not a fast-forward; using standard updater')

    return null
  }

  const diffResult = await runGit(['diff', '--name-only', `${beforeSha}..${targetSha}`], {
    cwd: updateRoot,
    env: gitEnv,
    timeoutMs: 10_000
  })

  if (diffResult.code !== 0) {
    deps.rememberLog('[hot-update] git diff failed; using standard updater')

    return null
  }

  const changedFiles = diffResult.stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)

  const plan = classifyHotUpdateTier(changedFiles)

  if (plan.tier === 'full-restart') {
    deps.rememberLog('[hot-update] Electron/packaging/dependency change detected; handing off to full updater')

    return null
  }

  deps.rememberLog(
    `[hot-update] applying ${plan.tier} hot-update (${changedFiles.length} file(s), ${beforeSha.slice(0, 8)}..${targetSha.slice(0, 8)})`
  )
  deps.emitUpdateProgress({
    stage: 'pull',
    message: 'Applying fast update…',
    percent: 28
  })

  const mergeResult = await runGit(['merge', '--ff-only', targetSha], {
    cwd: updateRoot,
    env: gitEnv,
    timeoutMs: 20_000
  })

  if (mergeResult.code !== 0) {
    await runGit(['merge', '--abort'], { cwd: updateRoot, env: gitEnv, timeoutMs: 5_000 }).catch(() => ({
      code: 1,
      stdout: '',
      stderr: ''
    }))
    deps.rememberLog('[hot-update] fast-forward merge failed; falling back to standard updater')

    return null
  }

  let activeSlot: LiveRendererSlot | null = null

  if (plan.needsRendererRebuild) {
    const liveRoot = liveUiRoot(hermesHome)
    const slotDir = path.join(liveRoot, `${targetSha.slice(0, 10)}-${Date.now()}`)
    const cacheDir = path.join(liveRoot, VITE_CACHE_DIR)
    const buildRenderer = deps.buildRenderer ?? defaultBuildRendererLive

    deps.emitUpdateProgress({
      stage: 'rebuild',
      message: 'Building updated UI…',
      percent: 55
    })

    try {
      await buildRenderer({ updateRoot, outDir: slotDir, cacheDir, hermesHome })
      activeSlot = activateLiveRendererSlot(liveRoot, slotDir, targetSha, deps.baseStampCommit)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      deps.rememberLog(`[hot-update] UI hot-build failed (${detail}); rolling back for full updater`)
      await runGit(['reset', '--hard', beforeSha], { cwd: updateRoot, env: gitEnv, timeoutMs: 10_000 }).catch(() => ({
        code: 1,
        stdout: '',
        stderr: ''
      }))
      rmSync(slotDir, { recursive: true, force: true })

      return null
    }
  }

  updateCheckoutInstallStamp(updateRoot, targetSha)
  deps.onHotStampUpdated?.(targetSha, activeSlot)

  if (plan.needsBackendRestart) {
    deps.emitUpdateProgress({
      stage: 'restart',
      message: 'Restarting Hermes engine…',
      percent: 82
    })

    try {
      await deps.stopBackendsForUpdate()
      await deps.startHermes()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      deps.rememberLog(`[hot-update] backend restart warning: ${detail}`)
    }
  }

  if (activeSlot) {
    deps.emitUpdateProgress({
      stage: 'restart',
      message: 'Refreshing Hermes window…',
      percent: 95
    })

    const delayMs = deps.reloadDelayMs ?? 120
    const nextIndex = activeSlot.index

    if (delayMs <= 0) {
      deps.reloadRendererWindows(nextIndex)
    } else {
      setTimeout(() => {
        deps.reloadRendererWindows(nextIndex)
      }, delayMs)
    }
  }

  const summary =
    plan.tier === 'renderer-only'
      ? `Updated UI (${targetSha.slice(0, 7)}) without closing Hermes.`
      : `Updated Hermes engine (${targetSha.slice(0, 7)}) without closing Hermes.`

  deps.emitUpdateProgress({
    stage: 'done',
    message: summary,
    percent: 100
  })

  return {
    ok: true,
    handedOff: false,
    hotApplied: true,
    hotTier: plan.tier,
    message: summary
  }
}
