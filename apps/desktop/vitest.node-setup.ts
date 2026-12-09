import { setTimeout as nodeSetTimeout } from 'node:timers'

import { afterAll, afterEach, beforeAll, vi } from 'vitest'

import {
  captureBaselineNodeState,
  hasCapturedBaselineNodeState,
  resetDesktopNodeFileState,
  resetDesktopNodeTestState
} from './src/test/reset-desktop-node-state'

// Snapshot pristine Node worker descriptors on file #1. On file #2+, skip the pre-file reset
// when the previous file's afterAll already left this worker clean; otherwise reset globals
// and the Vite module graph before the next file's imports run (covers filtered `-t` runs
// whose skipped files never execute afterAll), then re-bind hooks to the fresh module graph.
const CLEAN_FOR_NEXT_FILE_SYMBOL = Symbol.for('vitest.desktopNodeCleanForNextFile')
const cleanHolder = globalThis as unknown as Record<symbol, boolean | undefined>
let activeReset = { resetDesktopNodeFileState, resetDesktopNodeTestState }

if (!hasCapturedBaselineNodeState()) {
  captureBaselineNodeState()
} else if (!cleanHolder[CLEAN_FOR_NEXT_FILE_SYMBOL]) {
  resetDesktopNodeFileState()
  activeReset = await import('./src/test/reset-desktop-node-state')
}

cleanHolder[CLEAN_FOR_NEXT_FILE_SYMBOL] = false

afterEach(() => activeReset.resetDesktopNodeTestState())

// The app loads non-English catalogs on demand (src/i18n/bundled.ts); a test that renders in a
// language expects that language already loaded, as it is after the first switch in the app. A
// hook rather than a top-level import, so the catalogs load inside this file's module graph, after
// its vi.mock()s registered.
beforeAll(async () => {
  const { BUNDLED_LOCALES, loadBundledCatalog } = await import('./src/i18n/bundled')
  await Promise.all(BUNDLED_LOCALES.map(loadBundledCatalog))
})

afterAll(async () => {
  if (vi.isFakeTimers()) {
    vi.useRealTimers()
  }

  await new Promise<void>(resolve => nodeSetTimeout(resolve, 0))
  // Wait for any un-awaited dynamic import() started by this file to finish walking Vite's
  // shared module graph before resetting globals/modules for the next file on this worker.
  await vi.dynamicImportSettled()
  activeReset.resetDesktopNodeFileState()
  cleanHolder[CLEAN_FOR_NEXT_FILE_SYMBOL] = true
})
