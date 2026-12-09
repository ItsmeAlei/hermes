/**
 * The catalogs compiled into the app, loaded on demand. English is the fallback every other locale
 * merges over, so it ships with the app shell; each other locale (its base catalog and its redesign
 * overlay) is a lazy chunk fetched the first time a window renders it. Together they are ~2 MB of
 * the renderer's boot path that a given install shows at most one of.
 *
 * Until a locale lands, `loadedBundledCatalog` has no entry for it: the registry resolves English
 * and the provider keeps the previous locale on screen (`./context`). App code reaches catalogs
 * only through the registry; `./catalog` is the eager record for tests and tooling.
 */

import { en } from './en'
import { enRedesign } from './redesign/en'
import type { RedesignOverlay } from './redesign/types'
import type { BundledLocale, Translations } from './types'

export interface BundledCatalog {
  base: Translations
  redesign: RedesignOverlay
}

type LazyLocale = Exclude<BundledLocale, 'en'>

const LOADERS: Record<LazyLocale, () => Promise<BundledCatalog>> = {
  zh: () =>
    Promise.all([import('./zh'), import('./redesign/zh')]).then(([b, r]) => ({ base: b.zh, redesign: r.zhRedesign })),
  'zh-hant': () =>
    Promise.all([import('./zh-hant'), import('./redesign/zh-hant')]).then(([b, r]) => ({
      base: b.zhHant,
      redesign: r.zhHantRedesign
    })),
  ja: () =>
    Promise.all([import('./ja'), import('./redesign/ja')]).then(([b, r]) => ({ base: b.ja, redesign: r.jaRedesign })),
  ar: () =>
    Promise.all([import('./ar'), import('./redesign/ar')]).then(([b, r]) => ({ base: b.ar, redesign: r.arRedesign })),
  ru: () =>
    Promise.all([import('./ru'), import('./redesign/ru')]).then(([b, r]) => ({ base: b.ru, redesign: r.ruRedesign })),
  fr: () =>
    Promise.all([import('./fr'), import('./redesign/fr')]).then(([b, r]) => ({ base: b.fr, redesign: r.frRedesign })),
  de: () =>
    Promise.all([import('./de'), import('./redesign/de')]).then(([b, r]) => ({ base: b.de, redesign: r.deRedesign })),
  es: () =>
    Promise.all([import('./es'), import('./redesign/es')]).then(([b, r]) => ({ base: b.es, redesign: r.esRedesign }))
}

export const BUNDLED_LOCALES = ['en', ...Object.keys(LOADERS)] as readonly BundledLocale[]

export function isBundledLocale(value: unknown): value is BundledLocale {
  return typeof value === 'string' && (value === 'en' || Object.hasOwn(LOADERS, value))
}

const loaded = new Map<BundledLocale, BundledCatalog>([['en', { base: en, redesign: enRedesign }]])
const pending = new Map<BundledLocale, Promise<BundledCatalog>>()

/** The locale's catalog once its chunk has loaded; English's is always present. */
export function loadedBundledCatalog(id: BundledLocale): BundledCatalog | undefined {
  return loaded.get(id)
}

/** Fetch one locale's chunk. Concurrent asks share one request; a failed one is forgotten so a
 *  later ask retries. */
export function loadBundledCatalog(id: BundledLocale): Promise<BundledCatalog> {
  const ready = loaded.get(id)

  if (ready) {
    return Promise.resolve(ready)
  }

  let request = pending.get(id)

  if (!request) {
    request = LOADERS[id as LazyLocale]()
      .then(catalog => {
        loaded.set(id, catalog)

        return catalog
      })
      .finally(() => pending.delete(id))
    pending.set(id, request)
  }

  return request
}
