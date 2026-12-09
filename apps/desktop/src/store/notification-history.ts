import { computed } from 'nanostores'

import { Codecs, persistentAtom } from '@/lib/persisted'

export type NotificationHistoryKind = 'error' | 'info' | 'success' | 'warning'
export type NotificationHistorySource = 'in-app' | 'native'

export interface NotificationHistoryEntry {
  id: string
  kind: NotificationHistoryKind
  source: NotificationHistorySource
  title?: string
  message: string
  detail?: string
  createdAt: number
}

export type NotificationHistoryInput = Omit<NotificationHistoryEntry, 'createdAt'> & {
  createdAt?: number
}

export const MAX_NOTIFICATION_HISTORY = 100

const HISTORY_KEY = 'hermes.desktop.notification-history.v1'
const SEEN_AT_KEY = 'hermes.desktop.notification-history.seen-at.v1'

const VALID_KINDS = new Set<string>(['error', 'info', 'success', 'warning'])
const VALID_SOURCES = new Set<string>(['in-app', 'native'])

function sanitizeHistoryEntry(raw: unknown): NotificationHistoryEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }

  const record = raw as Record<string, unknown>

  if (
    typeof record.id !== 'string' ||
    !record.id ||
    typeof record.kind !== 'string' ||
    !VALID_KINDS.has(record.kind) ||
    typeof record.source !== 'string' ||
    !VALID_SOURCES.has(record.source) ||
    typeof record.message !== 'string' ||
    !record.message ||
    typeof record.createdAt !== 'number' ||
    !Number.isFinite(record.createdAt)
  ) {
    return null
  }

  return {
    createdAt: record.createdAt,
    id: record.id,
    kind: record.kind as NotificationHistoryKind,
    message: record.message,
    source: record.source as NotificationHistorySource,
    ...(typeof record.title === 'string' && record.title ? { title: record.title } : {}),
    ...(typeof record.detail === 'string' && record.detail ? { detail: record.detail } : {})
  }
}

const historyCodec = Codecs.json<NotificationHistoryEntry[]>(raw => {
  if (!Array.isArray(raw)) {
    return []
  }

  return raw
    .map(sanitizeHistoryEntry)
    .filter((entry): entry is NotificationHistoryEntry => entry !== null)
    .slice(0, MAX_NOTIFICATION_HISTORY)
})

const seenAtCodec = {
  decode: (raw: string): number => {
    const parsed = Number(raw)

    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0
  },
  encode: (value: number): null | string => (value > 0 ? String(value) : null)
}

/**
 * Persistent newest-first log of past in-app & native notifications (survives toast
 * dismissal and app reloads) so the header bell popover can show full history
 * with timestamps.
 */
export const $notificationHistory = persistentAtom<NotificationHistoryEntry[]>(HISTORY_KEY, [], historyCodec)

export const $notificationHistorySeenAt = persistentAtom<number>(SEEN_AT_KEY, 0, seenAtCodec)

export const $unreadNotificationHistoryCount = computed(
  [$notificationHistory, $notificationHistorySeenAt],
  (entries, seenAt) => entries.filter(entry => entry.createdAt > seenAt).length
)

/** Record a notification in newest-first history, updating in place if an entry with the same id exists. */
export function recordNotificationHistory(input: NotificationHistoryInput): void {
  const message = input.message.trim() || input.title?.trim() || ''

  if (!message) {
    return
  }

  const title = input.title?.trim()
  const detail = input.detail?.trim()
  const entry: NotificationHistoryEntry = {
    createdAt: input.createdAt ?? Date.now(),
    id: input.id,
    kind: input.kind,
    message,
    source: input.source,
    ...(title && title !== message ? { title } : {}),
    ...(detail && detail !== message ? { detail } : {})
  }

  const next = [entry, ...$notificationHistory.get().filter(item => item.id !== entry.id)].slice(
    0,
    MAX_NOTIFICATION_HISTORY
  )

  $notificationHistory.set(next)
}

/** Mark all currently recorded history entries as seen. */
export function markNotificationHistorySeen(at: number = Date.now()): void {
  const latest = $notificationHistory.get()[0]?.createdAt ?? 0
  const next = Math.max($notificationHistorySeenAt.get(), at, latest)

  if (next > $notificationHistorySeenAt.get()) {
    $notificationHistorySeenAt.set(next)
  }
}

/** Remove one entry from notification history. */
export function removeNotificationHistoryEntry(id: string): void {
  const current = $notificationHistory.get()
  const next = current.filter(entry => entry.id !== id)

  if (next.length !== current.length) {
    $notificationHistory.set(next)
  }
}

/** Clear all stored notification history and mark seen up to now. */
export function clearNotificationHistory(): void {
  $notificationHistory.set([])
  markNotificationHistorySeen()
}

function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** Concise localized timestamp: time only today, month+day+time this year, full year otherwise. */
export function formatNotificationTimestamp(
  createdAt: number,
  now: number = Date.now(),
  locale?: string
): string {
  const date = new Date(createdAt)
  const ref = new Date(now)

  if (sameLocalDay(date, ref)) {
    return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date)
  }

  if (date.getFullYear() === ref.getFullYear()) {
    return new Intl.DateTimeFormat(locale, {
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      month: 'short'
    }).format(date)
  }

  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    month: 'short',
    year: 'numeric'
  }).format(date)
}

/** Full timestamp with seconds for tooltip titles. */
export function formatNotificationFullTimestamp(createdAt: number, locale?: string): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'medium'
  }).format(new Date(createdAt))
}
