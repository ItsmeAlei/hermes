import { contextPickBase } from '@/lib/context-variant'
import { Codecs, persistentAtom } from '@/lib/persisted'

const STORAGE_KEY = 'hermes.desktop.unused-models'

/**
 * Strip `-900k` context and `-fast` speed suffixes so dragging a collapsed
 * family row disables the base model and its variant siblings consistently.
 */
export function baseUnusedModelId(modelId: string): string {
  const withoutContext = contextPickBase(modelId) ?? modelId.trim()

  return withoutContext.replace(/-fast$/i, '')
}

/** Canonical `provider::model` storage key for a disabled model. */
export function unusedModelKey(providerSlug: string, modelId: string): string {
  return `${providerSlug}::${baseUnusedModelId(modelId)}`
}

/** Parse a `provider::model` unused-model key, returning null if malformed. */
export function parseUnusedModelKey(key: string): { model: string; provider: string } | null {
  const split = key.indexOf('::')

  if (split <= 0 || split + 2 >= key.length) {
    return null
  }

  return { model: key.slice(split + 2), provider: key.slice(0, split) }
}

/**
 * Ordered list of individual models (`provider::model`) dragged into the UNUSED
 * section of the model picker. Persisted globally in localStorage and never
 * pruned on catalog refreshes so switching profiles keeps choices intact.
 */
export const $unusedModels = persistentAtom<string[]>(STORAGE_KEY, [], Codecs.stringArray)

/** Move a single model into the UNUSED list if not already present. */
export function markModelUnused(providerSlug: string, modelId: string): void {
  const key = unusedModelKey(providerSlug, modelId)
  const current = $unusedModels.get()

  if (!current.includes(key)) {
    $unusedModels.set([...current, key])
  }
}

/** Restore a single model from the UNUSED list back into active circulation. */
export function restoreUnusedModel(providerSlug: string, modelId: string): void {
  const exactKey = `${providerSlug}::${modelId}`
  const canonicalKey = unusedModelKey(providerSlug, modelId)
  const current = $unusedModels.get()
  const next = current.filter(entry => entry !== exactKey && entry !== canonicalKey)

  if (next.length !== current.length) {
    $unusedModels.set(next)
  }
}

/** Save a reordered list of visible UNUSED model keys while preserving entries
 *  belonging to other profiles at the end. */
export function reorderUnusedModels(shownKeys: readonly string[]): void {
  const deduped = shownKeys.filter((key, index) => shownKeys.indexOf(key) === index)
  const visible = new Set(deduped)

  $unusedModels.set([...deduped, ...$unusedModels.get().filter(key => !visible.has(key))])
}

/** True when `modelId` (or its `-fast` / `-900k` sibling) is marked unused. */
export function isModelUnused(unusedModelKeys: readonly string[], providerSlug: string, modelId: string): boolean {
  if (unusedModelKeys.length === 0) {
    return false
  }

  const exactKey = `${providerSlug}::${modelId}`
  const targetBase = `${providerSlug}::${baseUnusedModelId(modelId)}`

  return unusedModelKeys.some(entry => {
    if (entry === exactKey || entry === targetBase) {
      return true
    }

    const parsed = parseUnusedModelKey(entry)

    return (
      parsed !== null &&
      parsed.provider === providerSlug &&
      `${parsed.provider}::${baseUnusedModelId(parsed.model)}` === targetBase
    )
  })
}

/** Single source of truth for Auto-Model, Search, Favorites, and Picker filtering. */
export function isModelOrProviderUnused(
  providerSlug: string,
  modelId: string,
  unusedProviders: readonly string[],
  unusedModels: readonly string[]
): boolean {
  return unusedProviders.includes(providerSlug) || isModelUnused(unusedModels, providerSlug, modelId)
}
