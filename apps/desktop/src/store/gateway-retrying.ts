import { atom } from 'nanostores'

/**
 * The active route's socket is down but the primary's reconnect loop is still retrying it (until the
 * loop escalates): the status bar reads "reconnecting" instead of "offline" meanwhile. Only the
 * primary reports; a secondary's down socket keeps reading offline. Kept out of session.ts and
 * gateway.ts so the many tests that mock those modules need not name it.
 */
export const $gatewayRetrying = atom(false)

let primaryRetrying = false

/** Publish the primary loop's state for the active route (`primaryActive`: the active route is the primary's). */
export function syncGatewayRetrying(primaryActive: boolean, retrying = primaryRetrying): void {
  primaryRetrying = retrying
  $gatewayRetrying.set(primaryRetrying && primaryActive)
}
