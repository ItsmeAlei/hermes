import { ar } from './ar'
import { de } from './de'
import { en } from './en'
import { es } from './es'
import { fr } from './fr'
import { ja } from './ja'
import { ru } from './ru'
import type { BundledLocale, Translations } from './types'
import { zh } from './zh'
import { zhHant } from './zh-hant'

/** Every compiled-in catalog, loaded eagerly — for tests and tooling only. App code must not import
 *  this module: it would pull all locales back onto the renderer's boot path. The app loads them on
 *  demand through `./bundled` and resolves strings with `resolveTranslations()` in `./registry`,
 *  which also layers runtime-registered languages (plugin and backend packs) over these. */
export const TRANSLATIONS: Record<BundledLocale, Translations> = {
  en,
  zh,
  'zh-hant': zhHant,
  ja,
  ar,
  ru,
  fr,
  de,
  es
}

export { BUNDLED_LOCALES, isBundledLocale } from './bundled'
