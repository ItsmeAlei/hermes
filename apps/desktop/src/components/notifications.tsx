import { useStore } from '@nanostores/react'
import { type CSSProperties, type ReactNode, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { CardStack, type CardStackAction } from '@/components/ui/card-stack'
import { Codicon } from '@/components/ui/codicon'
import { CopyButton } from '@/components/ui/copy-button'
import { useI18n } from '@/i18n'
import { triggerHaptic } from '@/lib/haptics'
import { AlertCircle, AlertTriangle, CheckCircle2, type IconComponent, Info } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { noticeIdForToast, recordFriction } from '@/store/desktop-metrics'
import {
  $notifications,
  type AppNotification,
  clearNotifications,
  dismissNotification,
  type NotificationKind
} from '@/store/notifications'
import { usePortalShell } from '@/store/shell-variant'

type ToneVariant = 'default' | 'destructive' | 'warning' | 'success'

/** A user dismissal (✕, swipe, clear all) is friction, counted by the toast's code-defined id only.
 *  Timers, action buttons and programmatic clears are not dismissals and go straight to the store. */
function noteUserDismissed(id: string) {
  recordFriction('notice_dismissed', noticeIdForToast(id))
}

function userDismiss(id: string) {
  noteUserDismissed(id)
  dismissNotification(id)
}

const tone: Record<NotificationKind, { icon: IconComponent; iconClass: string; variant: ToneVariant }> = {
  error: { icon: AlertCircle, iconClass: 'text-destructive', variant: 'destructive' },
  warning: { icon: AlertTriangle, iconClass: 'text-primary', variant: 'warning' },
  info: { icon: Info, iconClass: 'text-muted-foreground', variant: 'default' },
  success: { icon: CheckCircle2, iconClass: 'text-primary', variant: 'success' }
}

// `hermes-toast-surface` is a hook for the redesign's floating language (portal-floating.css).
const STACK_SURFACE =
  'hermes-toast-surface pointer-events-auto rounded-xl border border-white/[0.11] bg-gradient-to-br from-popover/96 via-popover/92 to-card/96 shadow-[0_14px_38px_rgba(0,0,0,0.48),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-xl'

const TONE_BADGE: Record<NotificationKind, { accent: string; ring: string }> = {
  error: { accent: '#e5534b', ring: 'bg-destructive/15 ring-destructive/25' },
  info: { accent: '#6fa8dc', ring: 'bg-primary/12 ring-white/10' },
  success: { accent: '#55a583', ring: 'bg-emerald-500/15 ring-emerald-500/25' },
  warning: { accent: '#e0a943', ring: 'bg-amber-500/15 ring-amber-500/25' }
}

function clampToastOffset(x: number, y: number): { x: number; y: number } {
  if (typeof window === 'undefined') {
    return { x, y }
  }

  const maxX = Math.max(240, window.innerWidth - 120)
  const maxY = Math.max(200, window.innerHeight - 100)

  return {
    x: Math.round(Math.min(maxX, Math.max(-maxX, x))),
    y: Math.round(Math.min(maxY, Math.max(-maxY, y)))
  }
}

function useDraggableToastOffset(resetToken: number) {
  const [offset, setOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{
    pointerId: number
    startOffsetX: number
    startOffsetY: number
    startX: number
    startY: number
  } | null>(null)

  useEffect(() => {
    if (resetToken === 0) {
      setOffset({ x: 0, y: 0 })
    }
  }, [resetToken])

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return
    }

    event.preventDefault()
    event.stopPropagation()
    dragRef.current = {
      pointerId: event.pointerId,
      startOffsetX: offset.x,
      startOffsetY: offset.y,
      startX: event.clientX,
      startY: event.clientY
    }
    setDragging(true)
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = dragRef.current

    if (!active || active.pointerId !== event.pointerId) {
      return
    }

    setOffset(
      clampToastOffset(
        active.startOffsetX + (event.clientX - active.startX),
        active.startOffsetY + (event.clientY - active.startY)
      )
    )
  }

  const handlePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const active = dragRef.current

    if (!active || active.pointerId !== event.pointerId) {
      return
    }

    dragRef.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
  }

  const handleDoubleClick = () => {
    setOffset({ x: 0, y: 0 })
  }

  return {
    dragHandleProps: {
      onDoubleClick: handleDoubleClick,
      onPointerCancel: handlePointerEnd,
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: handlePointerEnd
    },
    dragging,
    offset
  }
}

function ToastDragHandle({
  dragHandleProps,
  dragging
}: {
  dragHandleProps: ReturnType<typeof useDraggableToastOffset>['dragHandleProps']
  dragging: boolean
}) {
  return (
    <div
      aria-label="Drag notification popup"
      className={cn(
        'group pointer-events-auto mx-auto mb-1 flex h-4 w-24 items-center justify-center rounded-full border border-white/[0.08] bg-popover/85 shadow-sm backdrop-blur-md select-none transition-colors hover:border-white/20 hover:bg-popover',
        dragging ? 'cursor-grabbing border-white/25' : 'cursor-grab'
      )}
      data-dragging={dragging ? 'true' : 'false'}
      data-testid="toast-drag-handle"
      title="Drag to move · Double-click to reset"
      {...dragHandleProps}
    >
      <span aria-hidden className="h-1 w-8 rounded-full bg-white/25 transition-colors group-hover:bg-white/50" />
    </div>
  )
}

function partitionNotifications(notifications: AppNotification[]) {
  const defaultStack: AppNotification[] = []
  const bottomRightStack: AppNotification[] = []

  for (const notification of notifications) {
    if (notification.placement === 'bottom-right') {
      bottomRightStack.push(notification)
    } else {
      defaultStack.push(notification)
    }
  }

  return { bottomRightStack, defaultStack }
}

export function NotificationStack() {
  const notifications = useStore($notifications)
  const { bottomRightStack, defaultStack } = partitionNotifications(notifications)
  const { t } = useI18n()
  const lastNotificationIdRef = useRef<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const copy = t.notifications
  const redesign = usePortalShell()

  useEffect(() => {
    if (defaultStack.length <= 1) {
      setExpanded(false)
    }
  }, [defaultStack.length])

  // eslint-disable-next-line hermes-desktop/no-atom-mirrored-ref -- legitimate non-atom ref write (see eslint rule comment)
  useEffect(() => {
    const latest = notifications[0]

    if (!latest || latest.id === lastNotificationIdRef.current) {
      return
    }

    lastNotificationIdRef.current = latest.id

    if (latest.kind === 'success') {
      triggerHaptic('success')
    } else if (latest.kind === 'error') {
      triggerHaptic('error')
    } else if (latest.kind === 'warning') {
      triggerHaptic('warning')
    }
  }, [notifications])

  // The redesign has one place for every kind (portal-shell.css): the stage's end corner, clear of
  // page headers and resting above a docked composer.
  if (redesign) {
    return <BottomRightStack anchored copy={copy} notifications={notifications} />
  }

  return (
    <>
      <TopCenterStack
        copy={copy}
        expanded={expanded}
        notifications={defaultStack}
        onToggleExpanded={() => setExpanded(v => !v)}
      />
      <BottomRightStack copy={copy} notifications={bottomRightStack} />
    </>
  )
}

// Portaled to <body> on the over-modal rung so a toast clears an open dialog —
// see the top-center variant below for why.
const REGION_BASE = 'pointer-events-none fixed z-(--z-over-modal) flex gap-2'

// Primary stack: top-center, collapsed to the latest toast with a "+N more"
// expander + clear-all — the noisy/important surface (errors, warnings,
// action toasts). Without the portal it lives inside the React root subtree,
// which any body-level dialog/overlay portal paints over — so a toast fired
// while a dialog is open was invisible.
function TopCenterStack({
  copy,
  expanded,
  notifications,
  onToggleExpanded
}: {
  copy: ReturnType<typeof useI18n>['t']['notifications']
  expanded: boolean
  notifications: AppNotification[]
  onToggleExpanded: () => void
}) {
  const older = notifications.slice(1)
  const { dragHandleProps, dragging, offset } = useDraggableToastOffset(notifications.length)

  return createPortal(
    <div
      aria-label={copy.region}
      className={cn(
        REGION_BASE,
        'left-1/2 top-[calc(var(--titlebar-band-height)+0.75rem)] w-[min(28rem,calc(100%-2rem))] -translate-x-1/2 flex-col p-1',
        expanded && 'max-h-[70vh] overflow-y-auto overscroll-contain'
      )}
      role="region"
    >
      <div
        className="flex flex-col"
        data-testid="toast-drag-container"
        style={
          offset.x !== 0 || offset.y !== 0
            ? { transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }
            : undefined
        }
      >
        {notifications.length > 0 && <ToastDragHandle dragging={dragging} dragHandleProps={dragHandleProps} />}
        <NotificationDeck expanded={expanded} notifications={notifications} />
        {older.length > 0 && (
          <div className="hermes-toast-controls pointer-events-auto flex min-h-8 items-center justify-between px-3 text-xs">
            <Button className="-ml-2" onClick={onToggleExpanded} size="xs" type="button" variant="text">
              {expanded ? copy.hide : copy.show} {copy.more(older.length)}
            </Button>
            <Button
              className="-mr-2"
              onClick={() => {
                notifications.forEach(notification => noteUserDismissed(notification.id))
                // Clears every transient toast, as before; persistent cards in
                // this stack go too, since Clear all is the explicit dismissal.
                clearNotifications()
                notifications.filter(notification => notification.persistent).forEach(notification => dismissNotification(notification.id))
              }}
              size="xs"
              type="button"
              variant="text"
            >
              {copy.clearAll}
            </Button>
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}

// Ambient confirmations use the same bounded depth, rising from the corner.
function BottomRightStack({
  anchored = false,
  copy,
  notifications
}: {
  /** Placed by the redesign's stylesheet (`hermes-toast-region`) instead of the corner utilities. */
  anchored?: boolean
  copy: ReturnType<typeof useI18n>['t']['notifications']
  notifications: AppNotification[]
}) {
  const [expanded, setExpanded] = useState(false)
  const older = notifications.slice(1)
  const { dragHandleProps, dragging, offset } = useDraggableToastOffset(notifications.length)

  useEffect(() => {
    if (!older.length) {
      setExpanded(false)
    }
  }, [older.length])

  return createPortal(
    <div
      aria-label={copy.region}
      className={cn(
        REGION_BASE,
        anchored ? 'hermes-toast-region' : 'right-4 bottom-4',
        'w-[min(24rem,calc(100%-2rem))] flex-col-reverse p-1',
        expanded && 'max-h-[70vh] overflow-y-auto overscroll-contain'
      )}
      role="region"
    >
      <div
        className="flex flex-col-reverse"
        data-testid="toast-drag-container"
        style={
          offset.x !== 0 || offset.y !== 0
            ? { transform: `translate3d(${offset.x}px, ${offset.y}px, 0)` }
            : undefined
        }
      >
        {older.length > 0 && (
          <div className="hermes-toast-controls pointer-events-auto flex items-center justify-between px-2 text-xs">
            <Button onClick={() => setExpanded(value => !value)} size="xs" variant="text">
              {expanded ? copy.hide : copy.show} {copy.more(older.length)}
            </Button>
            <Button
              onClick={() => notifications.forEach(notification => userDismiss(notification.id))}
              size="xs"
              variant="text"
            >
              {copy.clearAll}
            </Button>
          </div>
        )}
        <NotificationDeck expanded={expanded} notifications={notifications} />
        {notifications.length > 0 && <ToastDragHandle dragging={dragging} dragHandleProps={dragHandleProps} />}
      </div>
    </div>,
    document.body
  )
}

export function NotificationDeck({
  notifications,
  expanded = false
}: {
  notifications: AppNotification[]
  expanded?: boolean
}) {
  return (
    <CardStack
      expanded={expanded}
      getKey={notification => notification.id}
      items={notifications}
      onSwipe={(notification, _side, action) => {
        void action.depart(() => userDismiss(notification.id))
      }}
      surfaceClassName={cn(STACK_SURFACE, 'rounded-xl')}
      swipeDirections={['left', 'right']}
    >
      {(notification, action) => <NotificationItem notification={notification} stack={action} />}
    </CardStack>
  )
}

// Emphasize only the leading money figure ("$16.00" — the amount used) with the
// accent color (semibold), leaving the rest of the line in its default muted
// tone. No accent, or no figure in the message → render the text untouched.
function renderMessage(message: string, accent?: string): ReactNode {
  const match = accent ? /\$\d+(?:\.\d{2})?/.exec(message) : null

  if (!match) {
    return message
  }

  const start = match.index
  const end = start + match[0].length

  return (
    <>
      {message.slice(0, start)}
      <span className="font-semibold" style={{ color: accent }}>
        {match[0]}
      </span>
      {message.slice(end)}
    </>
  )
}

// AlertTitle defaults to a single-line clamp. Toast errors are often a full
// sentence, so the toast wraps — then caps height and scrolls instead of
// growing down the chat or clipping with an ellipsis.
export function toastTitleClassName() {
  return 'col-start-auto line-clamp-none max-h-[4.5em] overflow-y-auto overscroll-contain whitespace-normal wrap-break-word'
}

function NotificationItem({ notification, stack }: { notification: AppNotification; stack: CardStackAction }) {
  const styles = tone[notification.kind]
  const badge = TONE_BADGE[notification.kind]
  const Icon = styles.icon
  const hasDetail = Boolean(notification.detail && notification.detail !== notification.message)
  const { t } = useI18n()
  const copy = t.notifications

  const accent = notification.accentColor ?? badge.accent
  const iconStyle: CSSProperties = notification.accentColor ? { color: notification.accentColor } : {}

  return (
    <Alert
      aria-live={!stack.active ? 'off' : notification.kind === 'error' ? 'assertive' : 'polite'}
      className="relative grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 border-0 bg-transparent px-3.5 py-3 text-xs shadow-none"
      role={notification.kind === 'error' ? 'alert' : 'status'}
      variant={styles.variant}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute top-2.5 bottom-2.5 left-1 w-[3px] rounded-full opacity-90"
        style={{ backgroundColor: accent }}
      />
      <div
        className={cn(
          'ml-1 flex size-8 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset',
          badge.ring
        )}
      >
        {notification.icon ? (
          <Codicon className={styles.iconClass} name={notification.icon} size="1rem" style={iconStyle} />
        ) : (
          <Icon className={cn('size-4', styles.iconClass)} style={iconStyle} />
        )}
      </div>
      <div className="col-start-2 min-w-0">
        {notification.title && (
          <AlertTitle className={cn(toastTitleClassName(), 'text-[13px] font-semibold tracking-[-0.01em] text-foreground')} title={notification.title}>
            {notification.title}
          </AlertTitle>
        )}
        <AlertDescription className="col-start-auto mt-0.5 text-[12.5px] leading-snug text-muted-foreground">
          <p className="m-0 wrap-break-word">{renderMessage(notification.message, notification.accentColor)}</p>
          {notification.meta && <p className="m-0 mt-0.5 text-[11px] text-muted-foreground/85 tabular-nums">{notification.meta}</p>}
          {hasDetail && <NotificationDetail detail={notification.detail || ''} />}
          {(notification.action || notification.secondaryAction) && (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {notification.action && (
                <Button
                  className="h-7 rounded-lg px-3 text-xs font-medium shadow-xs"
                  disabled={stack.busy || !stack.active}
                  onClick={() => {
                    void stack.depart(() => {
                      notification.action?.onClick()
                      dismissNotification(notification.id)
                    })
                  }}
                  size="sm"
                  type="button"
                  variant="default"
                >
                  {notification.action.label}
                </Button>
              )}
              {notification.secondaryAction && (
                <Button
                  className="h-7 rounded-lg px-3 text-xs font-medium"
                  disabled={stack.busy || !stack.active}
                  onClick={() => {
                    void stack.depart(() => {
                      notification.secondaryAction?.onClick()
                      dismissNotification(notification.id)
                    })
                  }}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {notification.secondaryAction.label}
                </Button>
              )}
            </div>
          )}
        </AlertDescription>
      </div>
      <Button
        aria-label={copy.dismiss}
        className="col-start-3 -mt-0.5 -mr-1 size-6 rounded-full text-muted-foreground transition-colors hover:bg-white/10 hover:text-foreground"
        disabled={stack.busy || !stack.active}
        onClick={() => {
          void stack.depart(() => userDismiss(notification.id))
        }}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <Codicon name="close" size="0.875rem" />
      </Button>
    </Alert>
  )
}

function NotificationDetail({ detail }: { detail: string }) {
  const { t } = useI18n()
  const copy = t.notifications

  return (
    <details className="mt-2 text-xs text-muted-foreground">
      <summary className="select-none font-medium text-muted-foreground hover:text-foreground">{copy.details}</summary>
      <div className="mt-1 rounded-md bg-background/65 p-2">
        <pre
          className="max-h-32 overflow-y-auto overscroll-contain whitespace-pre-wrap wrap-break-word font-mono text-[0.6875rem] leading-relaxed"
          data-selectable-text="true"
        >
          {detail}
        </pre>
        <CopyButton
          appearance="inline"
          className="mt-1 rounded px-1.5 py-0.5 text-[0.6875rem]"
          errorMessage={copy.copyDetailFailed}
          iconClassName="size-3"
          label={copy.copyDetail}
          text={detail}
        >
          {copy.copyDetail}
        </CopyButton>
      </div>
    </details>
  )
}

export function InlineNotice({
  kind = 'info',
  title,
  children,
  className
}: {
  kind?: NotificationKind
  title?: string
  children: ReactNode
  className?: string
}) {
  const styles = tone[kind]
  const Icon = styles.icon

  return (
    <Alert className={cn('min-w-0', className)} role={kind === 'error' ? 'alert' : 'status'} variant={styles.variant}>
      <Icon />
      {title && <AlertTitle>{title}</AlertTitle>}
      <AlertDescription className={cn(!title && 'row-start-1')}>{children}</AlertDescription>
    </Alert>
  )
}
