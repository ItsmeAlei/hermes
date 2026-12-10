// Rebuild a packaged app's app.asar around a freshly built dist/, without electron-builder.
//
// electron-builder packs `files: ['dist/**', 'package.json']` with `asar.unpack` covering
// dist/**, so app.asar holds only package.json plus header entries for the unpacked dist
// tree. When nothing but the compiled bundles changed, an update writes the small app.asar
// header + package.json directly and hard-links dist/** into app.asar.unpacked/dist (falling
// back to copy only across filesystems), avoiding redundant multi-thousand-file copies.
//
// Exit 3 means "this archive is not the layout above": the caller falls back to a full pack.
import { createHash } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, writeFileSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'

import * as asar from '@electron/asar'

import { isMain } from './utils.mjs'

export const NOT_PATCHABLE = 3
const INTEGRITY_BLOCK_SIZE = 4 * 1024 * 1024
const IO_CONCURRENCY = 32

function align4(n) {
  return (n + 3) & ~3
}

function encodePickleString(str) {
  const strBuf = Buffer.from(str, 'utf8')
  const payloadSize = align4(4 + strBuf.length)
  const buf = Buffer.alloc(4 + payloadSize)
  buf.writeUInt32LE(payloadSize, 0)
  buf.writeInt32LE(strBuf.length, 4)
  strBuf.copy(buf, 8)
  return buf
}

function encodePickleUInt32(value) {
  const buf = Buffer.alloc(8)
  buf.writeUInt32LE(4, 0)
  buf.writeUInt32LE(value, 4)
  return buf
}

function computeBufferIntegrity(buf) {
  const fileHash = createHash('sha256').update(buf).digest('hex')
  const blocks = []
  if (buf.length === 0) {
    blocks.push(fileHash)
  } else {
    for (let offset = 0; offset < buf.length; offset += INTEGRITY_BLOCK_SIZE) {
      const slice = buf.subarray(offset, Math.min(offset + INTEGRITY_BLOCK_SIZE, buf.length))
      blocks.push(createHash('sha256').update(slice).digest('hex'))
    }
  }
  return {
    algorithm: 'SHA256',
    hash: fileHash,
    blockSize: INTEGRITY_BLOCK_SIZE,
    blocks,
  }
}

async function runPool(items, concurrency, fn) {
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++
      await fn(items[idx], idx)
    }
  })
  await Promise.all(workers)
}

async function collectDistEntries(distRoot) {
  const dirs = ['']
  const files = []
  let queueIdx = 0
  while (queueIdx < dirs.length) {
    const relDir = dirs[queueIdx++]
    const absDir = relDir ? join(distRoot, relDir) : distRoot
    const entries = await readdir(absDir, { withFileTypes: true })
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        dirs.push(rel)
      } else if (entry.isFile()) {
        files.push(rel)
      } else if (entry.isSymbolicLink()) {
        const st = await stat(join(distRoot, rel))
        if (st.isDirectory()) dirs.push(rel)
        else if (st.isFile()) files.push(rel)
      }
    }
  }
  return { dirs, files }
}

function insertHeaderEntry(distNode, relParts, entryMeta) {
  let node = distNode
  for (let i = 0; i < relParts.length - 1; i++) {
    const part = relParts[i]
    if (!node.files[part]) {
      node.files[part] = { files: {}, unpacked: true }
    }
    node = node.files[part]
  }
  node.files[relParts[relParts.length - 1]] = entryMeta
}

function linkOrCopyFileSync(src, dst) {
  try {
    linkSync(src, dst)
    return true
  } catch {
    return false
  }
}

/** True when the archive holds nothing but package.json and the dist tree. */
export function patchableArchive(liveAsar) {
  const entries = asar.listPackage(liveAsar, { isPack: false }).map(entry => entry.replaceAll('\\', '/'))
  return entries.includes('/package.json')
    && entries.every(entry => entry === '/package.json' || entry === '/dist' || entry.startsWith('/dist/'))
}

/** Write `outAsar` (and `outAsar`.unpacked/dist) from the live archive's package.json and `dist`. */
export async function patchPackagedAsar({ liveAsar, dist, outAsar }) {
  if (!existsSync(join(dist, 'index.html')) || !patchableArchive(liveAsar)) return false

  const pkgBytes = asar.extractFile(liveAsar, 'package.json')
  const { dirs, files } = await collectDistEntries(dist)
  const unpackedDistRoot = `${outAsar}.unpacked/dist`.replaceAll('/', process.platform === 'win32' ? '\\' : '/')

  // Pre-create unpacked directories once per folder (not per file).
  mkdirSync(dirname(outAsar), { recursive: true })
  await Promise.all(
    dirs.map(relDir => mkdir(relDir ? join(unpackedDistRoot, relDir) : unpackedDistRoot, { recursive: true })),
  )

  const fileMetadata = new Array(files.length)
  await runPool(files, IO_CONCURRENCY, async (relPath, idx) => {
    const srcPath = join(dist, relPath)
    const dstPath = join(unpackedDistRoot, relPath)
    const [buf, st] = await Promise.all([readFile(srcPath), stat(srcPath)])
    if (!linkOrCopyFileSync(srcPath, dstPath)) {
      await copyFile(srcPath, dstPath)
    }
    const meta = {
      size: buf.length,
      unpacked: true,
      integrity: computeBufferIntegrity(buf),
    }
    if (process.platform !== 'win32' && (st.mode & 0o100)) {
      meta.executable = true
    }
    fileMetadata[idx] = meta
  })

  const distTree = { files: {}, unpacked: true }
  for (const relDir of dirs) {
    if (!relDir) continue
    const parts = relDir.split('/')
    let node = distTree
    for (const part of parts) {
      if (!node.files[part]) {
        node.files[part] = { files: {}, unpacked: true }
      }
      node = node.files[part]
    }
  }
  for (let i = 0; i < files.length; i++) {
    insertHeaderEntry(distTree, files[i].split('/'), fileMetadata[i])
  }

  const headerObj = {
    files: {
      dist: distTree,
      'package.json': {
        size: pkgBytes.length,
        offset: '0',
        integrity: computeBufferIntegrity(pkgBytes),
      },
    },
  }
  const headerPickle = encodePickleString(JSON.stringify(headerObj))
  const sizePickle = encodePickleUInt32(headerPickle.length)
  writeFileSync(outAsar, Buffer.concat([sizePickle, headerPickle, pkgBytes]))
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
