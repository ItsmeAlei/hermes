import { Codecs, persistentAtom } from '@/lib/persisted'

const STORAGE_KEY = 'hermes.desktop.provider-order'

/** The user's own order for the model picker's provider groups, as provider
 *  slugs, set by dragging a group header. Empty until the first drag, so the
 *  default order holds until then. Kept globally in localStorage like
 *  `$collapsedProviders`, and for the same reason never pruned: a slug another
 *  profile shows keeps its place for when that profile is active again. */
export const $providerOrder = persistentAtom<string[]>(STORAGE_KEY, [], Codecs.stringArray)

/** `items` in the saved order; anything the order has not seen yet (a provider
 *  connected after the last drag) follows, in the order it came in. */
export function applyProviderOrder<T extends { slug: string }>(items: readonly T[], order: readonly string[]): T[] {
  if (order.length === 0) {
    return [...items]
  }

  const rank = new Map(order.map((slug, index) => [slug, index]))
  const at = (item: T) => rank.get(item.slug) ?? order.length

  return [...items].sort((a, b) => at(a) - at(b))
}

/** Save `shown` (the groups on screen, in their new order) as the order. Saved
 *  slugs not on screen stay behind them, so another profile's order survives. */
export function saveProviderOrder(shown: readonly string[]): void {
  const onScreen = new Set(shown)

  $providerOrder.set([...shown, ...$providerOrder.get().filter(slug => !onScreen.has(slug))])
}

/** Move one group `step` places (−1 up, +1 down) among `shown`; no-op at either end. */
export function moveProvider(shown: readonly string[], slug: string, step: number): void {
  const from = shown.indexOf(slug)
  const to = from + step

  if (from < 0 || to < 0 || to >= shown.length) {
    return
  }

  const next = [...shown]

  next.splice(to, 0, ...next.splice(from, 1))
  saveProviderOrder(next)
}
