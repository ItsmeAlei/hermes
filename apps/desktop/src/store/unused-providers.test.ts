// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  $unusedProviders,
  markProviderUnused,
  reorderUnusedProviders,
  restoreUnusedProvider
} from './unused-providers'

beforeEach(() => {
  window.localStorage.clear()
  $unusedProviders.set([])
})

afterEach(() => {
  window.localStorage.clear()
})

describe('unused providers store', () => {
  it('adds a provider slug once and persists to localStorage', () => {
    markProviderUnused('openai-api')
    markProviderUnused('nanogpt')
    markProviderUnused('openai-api')

    expect($unusedProviders.get()).toEqual(['openai-api', 'nanogpt'])
    expect(JSON.parse(window.localStorage.getItem('hermes.desktop.unused-providers') ?? '[]')).toEqual([
      'openai-api',
      'nanogpt'
    ])
  })

  it('restores a provider slug and ignores absent slugs', () => {
    $unusedProviders.set(['openai-api', 'nanogpt'])
    restoreUnusedProvider('missing')
    expect($unusedProviders.get()).toEqual(['openai-api', 'nanogpt'])

    restoreUnusedProvider('openai-api')
    expect($unusedProviders.get()).toEqual(['nanogpt'])
  })

  it('reorders visible unused slugs while preserving off-profile entries', () => {
    $unusedProviders.set(['off-profile', 'a', 'b'])
    reorderUnusedProviders(['b', 'a'])

    expect($unusedProviders.get()).toEqual(['b', 'a', 'off-profile'])
  })
})
