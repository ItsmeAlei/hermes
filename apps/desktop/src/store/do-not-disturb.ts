import { atom } from 'nanostores'

import { persistString, storedString } from '@/lib/storage'

const DND_STORAGE_KEY = 'hermes:do-not-disturb.v1'

function readDoNotDisturb(): boolean {
  return storedString(DND_STORAGE_KEY) === 'true'
}

export const $doNotDisturb = atom<boolean>(readDoNotDisturb())

export function isDoNotDisturbEnabled(): boolean {
  return $doNotDisturb.get()
}

export function setDoNotDisturb(enabled: boolean): void {
  const next = Boolean(enabled)
  $doNotDisturb.set(next)
  persistString(DND_STORAGE_KEY, next ? 'true' : 'false')

  if (next && typeof window !== 'undefined') {
    void window.hermesDesktop?.closeResponsePopup?.()?.catch(() => {})
  }
}

export function toggleDoNotDisturb(): boolean {
  const next = !isDoNotDisturbEnabled()
  setDoNotDisturb(next)
  return next
}

export function resetDoNotDisturbForTest(): void {
  $doNotDisturb.set(false)
}
