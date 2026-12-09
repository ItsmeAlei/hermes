import { persistStringArray, storedStringArray } from '@/lib/storage'

const STORAGE_KEY = 'hermes.desktop.model-switch-prompt-skip'
// Oldest entries drop off so the list can't grow without bound over months.
const MAX_SESSIONS = 200

let skipped: string[] | null = null

const load = () => (skipped ??= storedStringArray(STORAGE_KEY))

/** True once the user chose "Don't ask again" for model switches in this session. Pass the
 *  stored (durable) session id so the choice survives a resume. */
export function modelSwitchPromptSkipped(sessionId: null | string | undefined): boolean {
  const key = sessionId || null

  return key !== null && load().includes(key)
}

/** Stop asking before model switches in this one session. Other sessions keep asking. */
export function skipModelSwitchPrompt(sessionId: null | string | undefined): void {
  const key = sessionId || null

  if (key === null || load().includes(key)) {
    return
  }

  skipped = [...load(), key].slice(-MAX_SESSIONS)
  persistStringArray(STORAGE_KEY, skipped)
}

/** Tests only. */
export function resetModelSwitchPromptSkip(): void {
  skipped = null
}
