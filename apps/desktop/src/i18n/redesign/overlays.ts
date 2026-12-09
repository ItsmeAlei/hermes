import type { BundledLocale } from '../types'

import { arRedesign } from './ar'
import { deRedesign } from './de'
import { enRedesign } from './en'
import { esRedesign } from './es'
import { frRedesign } from './fr'
import { jaRedesign } from './ja'
import { ruRedesign } from './ru'
import type { RedesignOverlay } from './types'
import { zhRedesign } from './zh'
import { zhHantRedesign } from './zh-hant'

/** Every overlay, loaded eagerly — for tests and tooling only. The app loads them on demand with
 *  their locale (`../bundled`). */
export const REDESIGN_OVERLAYS: Record<BundledLocale, RedesignOverlay> = {
  en: enRedesign,
  zh: zhRedesign,
  'zh-hant': zhHantRedesign,
  ja: jaRedesign,
  ar: arRedesign,
  ru: ruRedesign,
  fr: frRedesign,
  de: deRedesign,
  es: esRedesign
}
