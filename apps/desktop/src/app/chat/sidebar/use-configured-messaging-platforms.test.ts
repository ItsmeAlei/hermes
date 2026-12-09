// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type * as Hermes from '@/hermes'

const getMessagingPlatforms = vi.fn()

vi.mock('@/hermes', async importOriginal => ({
  ...(await importOriginal<typeof Hermes>()),
  getMessagingPlatforms: (...args: unknown[]) => getMessagingPlatforms(...args)
}))

import { useConfiguredMessagingPlatforms } from './use-configured-messaging-platforms'

describe('useConfiguredMessagingPlatforms', () => {
  it('returns only the platforms that are set up', async () => {
    getMessagingPlatforms.mockResolvedValue({
      platforms: [
        { configured: true, id: 'telegram' },
        { configured: false, id: 'discord' }
      ]
    })

    const { result } = renderHook(() => useConfiguredMessagingPlatforms('default', true))

    await waitFor(() => expect(result.current).toEqual(['telegram']))
  })

  it('does not fetch while the gateway is down', () => {
    getMessagingPlatforms.mockClear()

    const { result } = renderHook(() => useConfiguredMessagingPlatforms('default', false))

    expect(getMessagingPlatforms).not.toHaveBeenCalled()
    expect(result.current).toEqual([])
  })
})
