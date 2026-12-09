import { useEffect, useState } from 'react'

import { useI18n } from '@/i18n'
import { backgroundEta, formatElapsed, formatRemaining } from '@/store/background-eta'
import type { ComposerStatusItem } from '@/store/composer-status'

const TICK_MS = 1_000

/** "~3m left" beside the Background label when the group has a real basis for
 *  one, otherwise "running 2m". Ticks only while a process is running. */
export function BackgroundEtaLabel({ items }: { items: readonly ComposerStatusItem[] }) {
  const { t } = useI18n()
  const [now, setNow] = useState(() => Date.now())
  const running = items.some(item => item.type === 'background' && item.state === 'running')

  useEffect(() => {
    if (!running) {
      return
    }

    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), TICK_MS)

    return () => clearInterval(timer)
  }, [running])

  const eta = running ? backgroundEta(items, now) : null

  if (!eta) {
    return null
  }

  return (
    <span className="text-[0.68rem] leading-4 text-muted-foreground/70 tabular-nums" data-slot="background-eta">
      {eta.kind === 'remaining'
        ? t.statusStack.timeLeft(formatRemaining(eta.ms))
        : t.statusStack.runningFor(formatElapsed(eta.ms))}
    </span>
  )
}
