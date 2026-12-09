import { Codecs, persistentAtom } from '@/lib/persisted'

const STORAGE_KEY = 'hermes.desktop.unused-providers'

/** Ordered list of provider slugs dragged into the UNUSED section of the model
 *  picker. Persisted to localStorage globally — presentation/picker-level
 *  organization, not a per-profile setting.
 *
 *  Like `$collapsedProviders` and `$providerOrder`, this is never pruned on
 *  catalog changes so providers belonging to another profile keep their unused
 *  state when that profile becomes active again.
 */
export const $unusedProviders = persistentAtom<string[]>(STORAGE_KEY, [], Codecs.stringArray)

/** Move a provider slug into the UNUSED list if it is not already there. */
export function markProviderUnused(slug: string): void {
  const current = $unusedProviders.get()

  if (!current.includes(slug)) {
    $unusedProviders.set([...current, slug])
  }
}

/** Remove a provider slug from the UNUSED list, re-enabling it in the catalog. */
export function restoreUnusedProvider(slug: string): void {
  const current = $unusedProviders.get()

  if (current.includes(slug)) {
    $unusedProviders.set(current.filter(entry => entry !== slug))
  }
}

/** Save a reordered list of visible UNUSED slugs while preserving any slugs
 *  belonging to other profiles at the end. */
export function reorderUnusedProviders(shown: readonly string[]): void {
  const deduped = shown.filter((slug, index) => shown.indexOf(slug) === index)
  const visible = new Set(deduped)

  $unusedProviders.set([...deduped, ...$unusedProviders.get().filter(slug => !visible.has(slug))])
}
