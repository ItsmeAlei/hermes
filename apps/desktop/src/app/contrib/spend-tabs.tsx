import { useEffect } from 'react'
import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'

import { getHermesConfigRecord, revealEnvVar } from '@/api/config'

/**
 * Spend status tabs (registered in controller.tsx): two unclickable lights in
 * the sessions strip — SPENT TODAY (what today's requests cost, per site) and
 * LEFT TODAY (what each prepaid balance still holds). The tab IS the surface
 * (`tabInert`); the pane body is never shown.
 *
 * Data comes straight from the providers (CORS-open endpoints), not the
 * gateway: InferHub reports today's spend and the remaining balance in one
 * `/v1/me/usage` call; OpenUncensored only exposes `/v1/credits`, so its
 * spent-today is tracked locally as settled balance drops (deltas persisted
 * per local day in localStorage — a balance RAISE is a top-up, never negative
 * spend). Keys are not embedded: the provider entry in config.yaml names its
 * `key_env`, and the value is revealed once via `/api/env/reveal` and cached
 * in memory. A failed fetch keeps the last known state — a status tab must
 * not blank on a transient hiccup.
 */

const SPEND_POLL_MS = 60_000

const INFERHUB_USAGE_URL = 'https://api.inferhub.dev/v1/me/usage'
const OPENUNCENSORED_CREDITS_URL = 'https://api.openuncensored.com/v1/credits'

const SITES = [
  { id: 'inferhub', tag: 'IH' },
  { id: 'openuncensored', tag: 'OU' }
] as const

type SiteId = (typeof SITES)[number]['id']

interface SiteSpend {
  ready: boolean
  spent: null | number
  left: null | number
}

const idleSite = (): SiteSpend => ({ ready: false, spent: null, left: null })

const $siteSpend = atom<Record<SiteId, SiteSpend>>({
  inferhub: idleSite(),
  openuncensored: idleSite()
})

interface ResolvedKeys {
  inferhub: string
  openuncensored: string
}

let keysPromise: Promise<ResolvedKeys> | null = null

function resolveProviderKeys(): Promise<ResolvedKeys> {
  keysPromise ??= (async () => {
    const record = await getHermesConfigRecord(undefined, { includeDefaults: false })
    const providers =
      (
        record as {
          providers?: Record<string, { api_key?: string; key_env?: string }>
        }
      ).providers ?? {}

    const keys = { inferhub: '', openuncensored: '' } as ResolvedKeys

    for (const site of SITES) {
      const entry = providers[site.id]

      if (!entry) {
        continue
      }

      let key = (entry.api_key ?? '').trim()
      // A `${VAR}` literal and a bare `key_env` both name an env var the
      // gateway keeps in .env — the renderer cannot read that file itself.
      const envName =
        key.startsWith('${') && key.endsWith('}') ? key.slice(2, -1) : key ? '' : (entry.key_env ?? '')

      if (envName) {
        key = await revealEnvVar(envName)
          .then(revealed => String(revealed.value ?? ''))
          .catch(() => '')
      }

      keys[site.id] = key
    }

    return keys
  })()

  keysPromise.catch(() => {
    // Don't cache a failed resolution — the next poll retries it.
    keysPromise = null
  })

  return keysPromise
}

async function fetchJson(url: string, apiKey: string): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15_000)

  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: controller.signal
    })

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

const asNumber = (value: unknown): null | number => {
  const parsed =
    typeof value === 'string' ? Number.parseFloat(value) : typeof value === 'number' ? value : Number.NaN

  return Number.isFinite(parsed) ? parsed : null
}

const OU_TRACK_KEY = 'hermes.spend-tabs.openuncensored.v1'

interface OpenuncensoredTrack {
  date: string
  spent: number
  lastBalance: null | number
}

const todayKey = (): string => {
  const now = new Date()

  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

function loadTrack(): OpenuncensoredTrack {
  try {
    const raw = JSON.parse(localStorage.getItem(OU_TRACK_KEY) ?? 'null') as OpenuncensoredTrack | null

    if (raw && typeof raw.date === 'string' && typeof raw.spent === 'number' && 'lastBalance' in raw) {
      return raw
    }
  } catch {
    // Corrupt or unavailable storage — start a fresh tracker.
  }

  return { date: '', spent: 0, lastBalance: null }
}

/** Settled balance drops inside the local day are spend; a raise is a top-up. */
function trackOpenuncensoredSpend(balance: null | number): null | number {
  if (balance == null) {
    return null
  }

  const today = todayKey()
  const previous = loadTrack()
  const track: OpenuncensoredTrack =
    previous.date === today ? previous : { date: today, spent: 0, lastBalance: null }

  if (track.lastBalance != null && balance < track.lastBalance) {
    track.spent += track.lastBalance - balance
  }

  track.lastBalance = balance

  try {
    localStorage.setItem(OU_TRACK_KEY, JSON.stringify(track))
  } catch {
    // Private-mode storage: keep the in-memory truth for this session only.
  }

  return track.spent
}

let pollStarted = false

async function pollSpendOnce(): Promise<void> {
  let keys: ResolvedKeys

  try {
    keys = await resolveProviderKeys()
  } catch {
    // Gateway unreachable or the config shape moved: keep the last known state.
    return
  }

  try {
    const usage = (await fetchJson(INFERHUB_USAGE_URL, keys.inferhub)) as {
      balance?: { amount_usdc?: string }
      window?: { spend_usdc?: string }
    }

    $siteSpend.set({
      ...$siteSpend.get(),
      inferhub: {
        ready: true,
        spent: asNumber(usage.window?.spend_usdc),
        left: asNumber(usage.balance?.amount_usdc)
      }
    })
  } catch {
    // Keep the last known state — a status tab must not blank on a hiccup.
  }

  try {
    const credits = (await fetchJson(OPENUNCENSORED_CREDITS_URL, keys.openuncensored)) as {
      data?: { balance_usd?: number; remaining_usd?: number }
    }

    $siteSpend.set({
      ...$siteSpend.get(),
      openuncensored: {
        ready: true,
        spent: trackOpenuncensoredSpend(asNumber(credits.data?.balance_usd)),
        left: asNumber(credits.data?.remaining_usd)
      }
    })
  } catch {
    // Same keep-last-known contract.
  }
}

/** Start the shared poll loop once; every subscriber just rides it. */
export function ensureSpendPolling(): void {
  if (pollStarted) {
    return
  }

  pollStarted = true
  void pollSpendOnce()
  setInterval(() => void pollSpendOnce(), SPEND_POLL_MS)
}

function useSpendSites(): Record<SiteId, SiteSpend> {
  useEffect(ensureSpendPolling, [])

  return useStore($siteSpend)
}

const fmt = (value: null | number): string => (value == null ? '–' : value.toFixed(2))

function SiteTrail({ values }: { values: Record<SiteId, string> }) {
  return (
    <span className="flex items-center gap-1 text-[0.625rem] leading-none tabular-nums">
      {SITES.map(site => (
        <span key={site.id} className="flex items-center gap-0.5">
          <span className="text-(--ui-text-tertiary)">{site.tag}</span>
          <span className="text-(--ui-text-secondary)">{values[site.id]}</span>
        </span>
      ))}
    </span>
  )
}

/** Per-site spend for today, trailing the SPENT TODAY tab label. */
export function SpentTodayTrail() {
  const sites = useSpendSites()

  return (
    <SiteTrail values={{ inferhub: fmt(sites.inferhub.spent), openuncensored: fmt(sites.openuncensored.spent) }} />
  )
}

/** Per-site remaining balance, trailing the LEFT TODAY tab label. */
export function LeftTodayTrail() {
  const sites = useSpendSites()

  return <SiteTrail values={{ inferhub: fmt(sites.inferhub.left), openuncensored: fmt(sites.openuncensored.left) }} />
}
