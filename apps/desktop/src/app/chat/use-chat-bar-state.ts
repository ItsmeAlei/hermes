import type { ModelOptionsResult } from '@hermes/shared'
import { useQuery } from '@tanstack/react-query'
import type * as React from 'react'
import { useMemo } from 'react'

import type { HermesGateway } from '@/hermes'
import { quickModelOptions } from '@/lib/chat-runtime'
import {
  currentModelCapabilities,
  findCatalogProvider,
  modelOptionsQueryKey,
  requestModelOptions
} from '@/lib/model-options'
import type { RuntimeCheckSnapshot } from '@/lib/runtime-readiness'

import type { ChatBarState } from './composer/types'

interface ChatBarStateOptions {
  activeGatewayProfile: string
  activeSessionId: null | string
  contextSuggestions: ChatBarState['tools']['suggestions']
  currentModel: string
  currentProvider: string
  gateway: HermesGateway | null
  gatewayOpen: boolean
  modelMenuContent?: React.ReactNode
  modelOptionsOwnerConnectionId?: string
  modelOptionsProfile?: string
  reasoningMenuContent?: React.ReactNode
  requestModelOptionsForOwner?: <T>(method: string, params?: Record<string, unknown>) => Promise<T>
}

// The composer's model / tools / voice state, backed by the model-options query
// for the active session's profile.
export function useChatBarState({
  activeGatewayProfile,
  activeSessionId,
  contextSuggestions,
  currentModel,
  currentProvider,
  gateway,
  gatewayOpen,
  modelMenuContent,
  modelOptionsOwnerConnectionId,
  modelOptionsProfile,
  reasoningMenuContent,
  requestModelOptionsForOwner
}: ChatBarStateOptions): ChatBarState {
  const modelOptionsQuery = useQuery<ModelOptionsResult>({
    queryKey: modelOptionsQueryKey(
      modelOptionsProfile || activeGatewayProfile,
      activeSessionId,
      modelOptionsOwnerConnectionId
    ),
    queryFn: () =>
      requestModelOptions({
        gateway: gateway || undefined,
        profile: modelOptionsProfile || activeGatewayProfile,
        request: requestModelOptionsForOwner,
        sessionId: activeSessionId
      }),
    enabled: gatewayOpen
  })

  const quickModels = useMemo(
    () => quickModelOptions(modelOptionsQuery.data, currentProvider, currentModel),
    [currentModel, currentProvider, modelOptionsQuery.data]
  )

  const caps = currentModelCapabilities(modelOptionsQuery.data, currentProvider, currentModel)
  const supportsReasoning = caps?.reasoning
  const supportsFast = caps ? Boolean(caps.fast) : undefined
  const supportsUltrafast = caps ? Boolean(caps.ultrafast) : undefined
  const contextWindow = caps?.context_window
  const catalogProvider = findCatalogProvider(modelOptionsQuery.data?.providers ?? [], currentProvider)
  const catalogProviderSlug = catalogProvider?.slug
  const providerKey = currentProvider.trim()

  // One live check per picked provider (`setup.runtime_check` with `live`): the gateway resolves the
  // pick's credentials, then asks the provider itself (an authenticated models-list GET: no chat
  // call, no tokens). Red only on a definite failure (key rejected, unreachable, server error) —
  // never on a guess; unknown while it runs. Cached per provider, re-checked when the pick changes
  // or after a minute on the next render, never polled.
  const runtimeCheckQuery = useQuery<RuntimeCheckSnapshot>({
    queryKey: ['composer-provider-live-check', modelOptionsProfile || activeGatewayProfile, providerKey],
    queryFn: () => {
      const dispatch = requestModelOptionsForOwner ?? gateway?.request.bind(gateway)

      if (!dispatch) {
        throw new Error('gateway unavailable')
      }

      return dispatch<RuntimeCheckSnapshot>('setup.runtime_check', { live: true, provider: providerKey })
    },
    enabled: gatewayOpen && Boolean(providerKey) && Boolean(requestModelOptionsForOwner || gateway),
    retry: false,
    staleTime: 60_000
  })

  // The catalog's lock list is the provider's own verdict for this account; everything else comes
  // from the live check. A check that errored (older gateway) leaves the pick uncolored.
  const unavailable =
    Boolean(currentModel && catalogProvider?.unavailable_models?.includes(currentModel)) ||
    runtimeCheckQuery.data?.ok === false

  const unavailableReason = unavailable ? runtimeCheckQuery.data?.error?.trim() || undefined : undefined
  const checking = runtimeCheckQuery.isLoading

  return useMemo<ChatBarState>(
    () => ({
      model: {
        model: currentModel,
        provider: currentProvider,
        canSwitch: gatewayOpen,
        checking,
        catalogProviderSlug,
        contextWindow,
        loading: !gatewayOpen || (!currentModel && !currentProvider),
        modelMenuContent,
        quickModels,
        reasoningMenuContent,
        supportsFast,
        supportsReasoning,
        supportsUltrafast,
        unavailable,
        unavailableReason
      },
      tools: {
        enabled: true,
        label: 'Add context',
        suggestions: contextSuggestions
      },
      voice: {
        enabled: true,
        active: false
      }
    }),
    [
      catalogProviderSlug,
      checking,
      contextSuggestions,
      contextWindow,
      currentModel,
      currentProvider,
      gatewayOpen,
      modelMenuContent,
      quickModels,
      reasoningMenuContent,
      supportsFast,
      supportsReasoning,
      supportsUltrafast,
      unavailable,
      unavailableReason
    ]
  )
}
