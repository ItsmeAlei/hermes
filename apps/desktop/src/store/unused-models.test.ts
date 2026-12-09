// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  $unusedModels,
  baseUnusedModelId,
  isModelOrProviderUnused,
  isModelUnused,
  markModelUnused,
  parseUnusedModelKey,
  reorderUnusedModels,
  restoreUnusedModel,
  unusedModelKey
} from './unused-models'

beforeEach(() => {
  window.localStorage.clear()
  $unusedModels.set([])
})

afterEach(() => {
  window.localStorage.clear()
})

describe('unused models store', () => {
  it('canonicalizes -fast and -900k siblings to their base model key', () => {
    expect(baseUnusedModelId('gpt-5-fast')).toBe('gpt-5')
    expect(baseUnusedModelId('gpt-6-sol-900k')).toBe('gpt-6-sol')
    expect(unusedModelKey('openai-api', 'gpt-5-fast')).toBe('openai-api::gpt-5')
    expect(parseUnusedModelKey('openai-api::gpt-5')).toEqual({ model: 'gpt-5', provider: 'openai-api' })
    expect(parseUnusedModelKey('invalid')).toBeNull()
  })

  it('adds models once, persists to localStorage, and matches siblings', () => {
    markModelUnused('openai-api', 'gpt-5-fast')
    markModelUnused('anthropic', 'claude-sonnet-5')
    markModelUnused('openai-api', 'gpt-5')

    expect($unusedModels.get()).toEqual(['openai-api::gpt-5', 'anthropic::claude-sonnet-5'])
    expect(JSON.parse(window.localStorage.getItem('hermes.desktop.unused-models') ?? '[]')).toEqual([
      'openai-api::gpt-5',
      'anthropic::claude-sonnet-5'
    ])
    expect(isModelUnused($unusedModels.get(), 'openai-api', 'gpt-5')).toBe(true)
    expect(isModelUnused($unusedModels.get(), 'openai-api', 'gpt-5-fast')).toBe(true)
    expect(isModelUnused($unusedModels.get(), 'openai-api', 'gpt-4o')).toBe(false)
  })

  it('restores models cleanly and supports provider or model union checks', () => {
    $unusedModels.set(['openai-api::gpt-5'])
    expect(isModelOrProviderUnused('openai-api', 'gpt-5', [], $unusedModels.get())).toBe(true)
    expect(isModelOrProviderUnused('anthropic', 'claude-sonnet-5', ['anthropic'], [])).toBe(true)
    expect(isModelOrProviderUnused('google', 'gemini-2.5-flash', ['anthropic'], $unusedModels.get())).toBe(false)

    restoreUnusedModel('openai-api', 'gpt-5-fast')
    expect($unusedModels.get()).toEqual([])
  })

  it('reorders visible unused models while keeping off-profile entries', () => {
    $unusedModels.set(['other::model', 'a::one', 'b::two'])
    reorderUnusedModels(['b::two', 'a::one'])

    expect($unusedModels.get()).toEqual(['b::two', 'a::one', 'other::model'])
  })
})
