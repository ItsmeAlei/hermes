import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as asar from '@electron/asar'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { patchPackagedAsar, patchableArchive } from './patch-packaged-asar.mjs'

let root

function tree(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}

/** An app.asar laid out the way electron-builder packs this app: package.json + unpacked dist/**. */
async function packagedArchive(files) {
  const src = tree(join(root, 'packed-src'), files)
  const resources = join(root, 'live', 'resources')
  mkdirSync(resources, { recursive: true })
  await asar.createPackageWithOptions(src, join(resources, 'app.asar'), { unpackDir: 'dist' })
  return join(resources, 'app.asar')
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'patch-asar-'))
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('patchPackagedAsar', () => {
  it('swaps the dist tree and keeps the packaged package.json bytes', async () => {
    const liveAsar = await packagedArchive({
      'package.json': '{"name":"hermes","main":"dist/electron-main.mjs","processed":true}',
      'dist/index.html': '<script type="module" src="./assets/old-1.js"></script>',
      'dist/assets/old-1.js': 'old',
      'dist/electron-main.mjs': 'main v1',
    })
    const dist = tree(join(root, 'new-dist'), {
      'index.html': '<script type="module" src="./assets/new-2.js"></script>',
      'assets/new-2.js': 'new',
      'electron-main.mjs': 'main v2',
    })
    const out = join(root, 'staged', 'resources')
    mkdirSync(out, { recursive: true })

    expect(await patchPackagedAsar({ liveAsar, dist, outAsar: join(out, 'app.asar'), scratch: root })).toBe(true)

    const entries = asar.listPackage(join(out, 'app.asar'), { isPack: false }).map(e => e.replaceAll('\\', '/'))
    expect(entries).toContain('/dist/assets/new-2.js')
    expect(entries).not.toContain('/dist/assets/old-1.js')
    expect(asar.extractFile(join(out, 'app.asar'), 'package.json').toString()).toContain('"processed":true')
    // dist/** is unpacked: Electron reads it from app.asar.unpacked, as electron-builder ships it.
    expect(readFileSync(join(out, 'app.asar.unpacked/dist/electron-main.mjs'), 'utf8')).toBe('main v2')
    expect(asar.statFile(join(out, 'app.asar'), 'dist/electron-main.mjs').unpacked).toBe(true)
    expect(statSync(join(out, 'app.asar.unpacked/dist/electron-main.mjs')).ino).toBe(
      statSync(join(dist, 'electron-main.mjs')).ino,
    )
    expect(asar.statFile(join(out, 'app.asar'), 'dist/electron-main.mjs').integrity?.algorithm).toBe('SHA256')
    expect(existsSync(join(out, 'app.asar.unpacked/package.json'))).toBe(false)
  })

  it('refuses an archive that carries more than package.json and dist', async () => {
    const liveAsar = await packagedArchive({
      'package.json': '{"main":"dist/electron-main.mjs"}',
      'dist/index.html': 'x',
      'node_modules/dep/index.js': 'dep',
    })
    const dist = tree(join(root, 'new-dist'), { 'index.html': 'y' })

    expect(patchableArchive(liveAsar)).toBe(false)
    expect(await patchPackagedAsar({ liveAsar, dist, outAsar: join(root, 'out.asar'), scratch: root })).toBe(false)
    expect(existsSync(join(root, 'out.asar'))).toBe(false)
  })

  it('refuses a dist without a renderer entry', async () => {
    const liveAsar = await packagedArchive({ 'package.json': '{}', 'dist/index.html': 'x' })
    const dist = tree(join(root, 'new-dist'), { 'electron-main.mjs': 'main' })

    expect(await patchPackagedAsar({ liveAsar, dist, outAsar: join(root, 'out.asar'), scratch: root })).toBe(false)
  })
})
