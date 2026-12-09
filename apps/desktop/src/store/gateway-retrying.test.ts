import { expect, it } from 'vitest'

import { $gatewayRetrying, syncGatewayRetrying } from './gateway-retrying'

it('shows the primary loop retrying only while the primary is the active route', () => {
  syncGatewayRetrying(true, true)
  expect($gatewayRetrying.get()).toBe(true)

  // Switching to a secondary hides it; switching back restores the remembered state.
  syncGatewayRetrying(false)
  expect($gatewayRetrying.get()).toBe(false)
  syncGatewayRetrying(true)
  expect($gatewayRetrying.get()).toBe(true)

  syncGatewayRetrying(true, false)
  expect($gatewayRetrying.get()).toBe(false)
  syncGatewayRetrying(true)
  expect($gatewayRetrying.get()).toBe(false)
})
