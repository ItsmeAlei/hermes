// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { $providerOrder, applyProviderOrder, moveProvider, saveProviderOrder } from './provider-order'

const rows = (...slugs: string[]) => slugs.map(slug => ({ slug }))
const slugsOf = (items: { slug: string }[]) => items.map(item => item.slug)

beforeEach(() => {
  window.localStorage.clear()
  $providerOrder.set([])
})

afterEach(() => {
  window.localStorage.clear()
})

describe('provider group order', () => {
  it('keeps the incoming order until the user has dragged something', () => {
    expect(slugsOf(applyProviderOrder(rows('a', 'b', 'c'), []))).toEqual(['a', 'b', 'c'])
  })

  it('follows the saved order and puts providers it has not seen at the end', () => {
    expect(slugsOf(applyProviderOrder(rows('new', 'a', 'b', 'c'), ['c', 'a', 'b']))).toEqual(['c', 'a', 'b', 'new'])
  })

  it('persists a reorder and keeps slugs another profile shows behind it', () => {
    $providerOrder.set(['x', 'a', 'b'])
    saveProviderOrder(['b', 'a'])

    expect($providerOrder.get()).toEqual(['b', 'a', 'x'])
    expect(JSON.parse(window.localStorage.getItem('hermes.desktop.provider-order') ?? '[]')).toEqual(['b', 'a', 'x'])
  })

  it('moves a group one place by keyboard and stops at either end', () => {
    moveProvider(['a', 'b', 'c'], 'c', -1)
    expect($providerOrder.get()).toEqual(['a', 'c', 'b'])

    moveProvider(['a', 'c', 'b'], 'a', -1)
    expect($providerOrder.get()).toEqual(['a', 'c', 'b'])
  })
})
