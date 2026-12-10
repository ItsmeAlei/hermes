#!/usr/bin/env node
// Builds only the desktop Vite renderer into an arbitrary live UI slot directory.
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

import { isMain, workspaceTool } from '../../../scripts/build/frontend-common.mjs'

export async function buildRendererLive({ source, out, cache }) {
  if (!source || !out) {
    throw new Error('--source and --out are required')
  }

  const rootDir = resolve(source)
  const appDir = join(rootDir, 'apps', 'desktop')
  const outDir = resolve(out)
  const cacheDir = cache ? resolve(cache) : join(outDir, '..', '.vite-cache')
  const publicDir = join(appDir, 'public')

  const { build } = await import(pathToFileURL(workspaceTool(rootDir, 'apps/desktop', 'vite')).href)

  await build({
    root: appDir,
    configLoader: 'runner',
    publicDir: existsSync(publicDir) ? publicDir : false,
    cacheDir,
    logLevel: 'error',
    build: {
      outDir,
      emptyOutDir: true
    }
  })

  const indexHtml = join(outDir, 'index.html')

  if (!existsSync(indexHtml)) {
    throw new Error(`Renderer live build did not produce ${indexHtml}`)
  }

  return indexHtml
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      source: { type: 'string' },
      out: { type: 'string' },
      cache: { type: 'string' }
    }
  })

  await buildRendererLive(values)
}
