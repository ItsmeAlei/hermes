import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'

import { getMessagingPlatforms, type ProfileScope, profileScopeKey } from '@/hermes'
import { $platformsChangeTick } from '@/store/live-sync'

const NONE: readonly string[] = []

/** Ids of the messaging platforms this profile has set up (Telegram, Discord…).
 *  The sidebar keeps a section for each one even when it has no chats left, so
 *  deleting the last Telegram thread doesn't make Telegram vanish. Refetches
 *  on a platforms change event, a new scope, or the gateway coming back. */
export function useConfiguredMessagingPlatforms(scope: ProfileScope, enabled: boolean): readonly string[] {
  const platformsTick = useStore($platformsChangeTick)
  const scopeKey = profileScopeKey(scope)
  const [ids, setIds] = useState<{ key: string; ids: readonly string[] }>({ ids: NONE, key: scopeKey })

  useEffect(() => {
    if (!enabled) {
      return
    }

    let cancelled = false

    try {
      getMessagingPlatforms(scope)
        .then(result => {
          if (!cancelled) {
            setIds({
              ids: result.platforms.filter(platform => platform.configured).map(platform => platform.id),
              key: scopeKey
            })
          }
        })
        .catch(() => undefined)
    } catch {
      // No desktop bridge (tests, a shell without messaging): nothing to keep.
    }

    return () => {
      cancelled = true
    }
  }, [enabled, platformsTick, scope, scopeKey])

  // A list from another scope never stands in for this one.
  return ids.key === scopeKey ? ids.ids : NONE
}
