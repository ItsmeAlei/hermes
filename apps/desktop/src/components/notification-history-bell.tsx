import { compactNumber } from '@hermes/shared'
import { useStore } from '@nanostores/react'
import { Fragment, type ReactElement, useEffect, useState } from 'react'

import { titlebarButtonClass } from '@/app/shell/titlebar'
import { TitlebarIcon } from '@/app/shell/titlebar-icon'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tip } from '@/components/ui/tooltip'
import { useI18n } from '@/i18n'
import { triggerHaptic } from '@/lib/haptics'
import { cn } from '@/lib/utils'
import { $doNotDisturb, toggleDoNotDisturb } from '@/store/do-not-disturb'
import {
  $notificationHistory,
  $notificationHistorySeenAt,
  $unreadNotificationHistoryCount,
  clearNotificationHistory,
  formatNotificationFullTimestamp,
  formatNotificationTimestamp,
  markNotificationHistorySeen,
  type NotificationHistoryEntry,
  type NotificationHistoryKind,
  removeNotificationHistoryEntry
} from '@/store/notification-history'

const KIND_ICON: Record<NotificationHistoryKind, { className: string; name: string }> = {
  error: { className: 'text-destructive', name: 'error' },
  info: { className: 'text-(--ui-text-secondary)', name: 'info' },
  success: { className: 'text-(--ui-green)', name: 'pass' },
  warning: { className: 'text-amber-500', name: 'warning' }
}

interface NotificationHistoryListProps {
  className?: string
  /** Timestamp cutoff captured when opening the popover so previously unread rows
   *  stay visibly badged during that view even after the bell badge clears. */
  seenCutoff?: number
  showEmpty?: boolean
  showHeader?: boolean
}

/**
 * Scrollable list of previous notifications with localized timestamps, unread
 * markers, single-row dismiss, and Clear all. Reused by both Classic's
 * titlebar bell and Portal's left-rail notification tray.
 */
export function NotificationHistoryList({
  className,
  seenCutoff = Number.POSITIVE_INFINITY,
  showEmpty = true,
  showHeader = true
}: NotificationHistoryListProps): ReactElement | null {
  const { locale, t } = useI18n()
  const entries = useStore($notificationHistory)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    setNow(Date.now())
  }, [entries.length])

  if (entries.length === 0 && !showEmpty) {
    return null
  }

  return (
    <div className={cn('flex flex-col', className)} data-testid="notification-history-list">
      {showHeader ? (
        <div className="flex items-center justify-between border-b border-(--ui-stroke-secondary) px-3 py-2">
          <span className="text-xs font-medium text-foreground">{t.settings.notifications.title}</span>
          {entries.length > 0 ? (
            <Button
              className="h-auto px-1.5 py-0.5 text-[0.6875rem] text-(--ui-text-tertiary) hover:text-foreground"
              data-testid="notification-history-clear"
              onClick={() => clearNotificationHistory()}
              size="sm"
              type="button"
              variant="ghost"
            >
              Clear all
            </Button>
          ) : null}
        </div>
      ) : null}
      {entries.length === 0 ? (
        <div className="px-3 py-6 text-center text-xs text-(--ui-text-tertiary)" data-testid="notification-history-empty">
          No notifications yet
        </div>
      ) : (
        <ul className="max-h-80 divide-y divide-(--ui-stroke-secondary)/60 overflow-y-auto py-1">
          {entries.map((entry: NotificationHistoryEntry) => {
            const icon = KIND_ICON[entry.kind]
            const isUnread = entry.createdAt > seenCutoff
            const shortTime = formatNotificationTimestamp(entry.createdAt, now, locale)
            const fullTime = formatNotificationFullTimestamp(entry.createdAt, locale)

            return (
              <li
                className="group flex items-start gap-2 px-3 py-2 text-xs transition-colors hover:bg-(--ui-control-hover-background)/50"
                data-notification-history-id={entry.id}
                key={entry.id}
              >
                <Codicon
                  aria-hidden
                  className={cn('mt-0.5 shrink-0', icon.className)}
                  name={icon.name}
                  size="0.8125rem"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
                      {isUnread ? (
                        <span
                          aria-label="Unread"
                          className="size-1.5 shrink-0 rounded-full bg-(--ui-accent)"
                          data-slot="notification-history-unread"
                        />
                      ) : null}
                      <span className="truncate">{entry.title ?? entry.message}</span>
                    </span>
                    <time
                      className="shrink-0 text-[0.6875rem] tabular-nums text-(--ui-text-tertiary)"
                      dateTime={new Date(entry.createdAt).toISOString()}
                      title={fullTime}
                    >
                      {shortTime}
                    </time>
                  </div>
                  {entry.title ? (
                    <p className="mt-0.5 break-words text-[0.75rem] text-(--ui-text-secondary)">{entry.message}</p>
                  ) : null}
                  {entry.detail ? (
                    <p className="mt-0.5 truncate text-[0.6875rem] text-(--ui-text-tertiary)" title={entry.detail}>
                      {entry.detail}
                    </p>
                  ) : null}
                </div>
                <button
                  aria-label="Dismiss notification"
                  className="mt-0.5 grid size-4 shrink-0 place-items-center rounded text-(--ui-text-tertiary) opacity-0 transition hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                  onClick={() => removeNotificationHistoryEntry(entry.id)}
                  type="button"
                >
                  <Codicon aria-hidden name="close" size="0.6875rem" />
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

/**
 * Titlebar bell button placed directly next to the Settings gear in Classic mode:
 * shows an unread count badge when new notifications arrive and opens the
 * persistent timestamped notification history popover.
 */
export function NotificationHistoryBell({ portal = false }: { portal?: boolean }): ReactElement {
  const { t } = useI18n()
  const unreadCount = useStore($unreadNotificationHistoryCount)
  const [open, setOpen] = useState(false)
  const [seenCutoff, setSeenCutoff] = useState(() => $notificationHistorySeenAt.get())

  const handleOpenChange = (next: boolean) => {
    if (next) {
      triggerHaptic('open')
      setSeenCutoff($notificationHistorySeenAt.get())
      markNotificationHistorySeen()
    }

    setOpen(next)
  }

  const label = t.settings.notifications.title
  const className = cn(portal ? 'portal-chrome-button' : [titlebarButtonClass, 'bg-transparent'], 'select-none')

  return (
    <Popover onOpenChange={handleOpenChange} open={open}>
      <Tip label={label} placement="toolbar">
        <PopoverTrigger asChild>
          <Button
            aria-expanded={open}
            aria-label={label}
            className={className}
            data-testid="titlebar-notifications-bell"
            onPointerDown={event => event.stopPropagation()}
            size="icon-titlebar"
            type="button"
            variant="ghost"
          >
            <Fragment>
              <span className="relative inline-flex">
                <TitlebarIcon name="bell" />
                {unreadCount > 0 ? (
                  <span
                    className="pointer-events-none absolute -top-2.5 -right-1.5 z-1"
                    data-testid="titlebar-notifications-badge"
                  >
                    <Badge aria-hidden size="overlay" variant="solid">
                      {compactNumber(unreadCount)}
                    </Badge>
                  </span>
                ) : null}
              </span>
            </Fragment>
          </Button>
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="end" className="w-80 p-0" side="bottom" sideOffset={8}>
        <NotificationHistoryList seenCutoff={seenCutoff} />
      </PopoverContent>
    </Popover>
  )
}

/**
 * Titlebar Do Not Disturb toggle placed directly beside the notifications bell:
 * mutes both floating response popups and corner/OS notification popups while
 * continuing to record notifications in bell history.
 */
export function DoNotDisturbButton({
  portal = false,
  testId = 'titlebar-dnd-toggle'
}: {
  portal?: boolean
  testId?: string
}): ReactElement {
  const dnd = useStore($doNotDisturb)
  const label = dnd ? 'Do Not Disturb: On (popups paused)' : 'Do Not Disturb: Off (mute popups)'
  const className = cn(
    portal ? 'portal-chrome-button' : [titlebarButtonClass, 'bg-transparent'],
    'select-none',
    dnd ? 'bg-amber-500/15 text-amber-500 hover:bg-amber-500/20 hover:text-amber-400' : undefined
  )

  return (
    <Tip label={label} placement="toolbar">
      <Button
        aria-label={label}
        aria-pressed={dnd}
        className={className}
        data-testid={testId}
        onClick={() => {
          triggerHaptic('selection')
          toggleDoNotDisturb()
        }}
        onPointerDown={event => event.stopPropagation()}
        size="icon-titlebar"
        type="button"
        variant="ghost"
      >
        <TitlebarIcon name="bell-slash" />
      </Button>
    </Tip>
  )
}
