import type { Translations } from '@/i18n/types'
import { confirm } from '@/store/confirm'
import { unpinSession } from '@/store/layout'
import { ownerLookupSessionRows, sessionMatchesStoredId, sessionPinId } from '@/store/session'

interface ConfirmDeleteSessionOptions {
  onDelete: () => unknown
  pinned: boolean
  sessionId: string
  t: Translations
  title: string
}

/** Ask before deleting a session, then delete it. Every delete surface (row
 *  menus, tab menus, the chat header, the Delete key) routes through here so
 *  none can skip the confirm (#61470).
 *
 *  The question lives in the shell-level confirm() host, not the caller: the
 *  sidebar unmounts at the narrow breakpoint, and a dialog owned there would
 *  vanish mid-resize. A PINNED row asks to unpin too: the pins snapshot is a
 *  separate store that a delete eviction never touches, so deleting one
 *  silently left it parked in the Pinned section. */
export function confirmDeleteSession({ onDelete, pinned, sessionId, t, title }: ConfirmDeleteSessionOptions) {
  const r = t.sidebar.row

  return confirm({
    busyLabel: r.deleting,
    confirmLabel: t.common.delete,
    description: pinned ? r.deletePinnedDesc(title) : r.deleteDesc(title),
    destructive: true,
    doneLabel: r.deleted,
    onConfirm: async () => {
      if (pinned) {
        const row = ownerLookupSessionRows().find(s => sessionMatchesStoredId(s, sessionId))

        if (row) {
          unpinSession(sessionPinId(row))
        }
      }

      await onDelete()
    },
    title: pinned ? r.deletePinnedTitle : r.deleteTitle
  })
}
