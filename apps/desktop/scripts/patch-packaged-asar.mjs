// Rebuild a packaged app's app.asar around a freshly built dist/, without electron-builder.
//
// electron-builder packs `files: ['dist/**', 'package.json']` with `asar.unpack` covering
// dist/**, so app.asar holds only package.json plus header entries for the unpacked dist
// tree. When nothing but the compiled bundles changed, an update can write that archive
// itself: keep the live archive's package.json bytes (electron-builder's processed copy),
// put the new dist beside it, and let @electron/asar write app.asar and app.asar.unpacked.
//
// Exit 3 means "this archive is not the layout above": the caller falls back to a full pack.
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

import * as asar from '@electron/asar'

import { isMain } from './utils.mjs'

export const NOT_PATCHABLE = 3

/** True when the archive holds nothing but package.json and the dist tree. */
export function patchableArchive(liveAsar) {
  const entries = asar.listPackage(liveAsar, { isPack: false }).map(entry => entry.replaceAll('\\', '/'))
  return entries.includes('/package.json')
    && entries.every(entry => entry === '/package.json' || entry === '/dist' || entry.startsWith('/dist/'))
}

/** Write `outAsar` (and `outAsar`.unpacked/dist) from the live archive's package.json and `dist`. */
export async function patchPackagedAsar({ liveAsar, dist, outAsar, scratch }) {
  if (!existsSync(join(dist, 'index.html')) || !patchableArchive(liveAsar)) return false
  const temp = mkdtempSync(join(scratch, 'asar-'))
  try {
    writeFileSync(join(temp, 'package.json'), asar.extractFile(liveAsar, 'package.json'))
    cpSync(dist, join(temp, 'dist'), { recursive: true })
    await asar.createPackageWithOptions(temp, outAsar, { unpackDir: 'dist' })
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  return true
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      'live-asar': { type: 'string' }, dist: { type: 'string' },
      'out-asar': { type: 'string' }, scratch: { type: 'string' },
    },
  })
  for (const name of ['live-asar', 'dist', 'out-asar', 'scratch']) {
    if (!values[name]) throw new Error(`--${name} is required`)
  }
  const patched = await patchPackagedAsar({
    liveAsar: values['live-asar'], dist: values.dist, outAsar: values['out-asar'], scratch: values.scratch,
  })
  if (!patched) process.exit(NOT_PATCHABLE)
}
