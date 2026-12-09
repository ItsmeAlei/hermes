import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Locale } from './types'

// The test setup preloads every catalog; these tests need the app's real starting point, where
// only English is in memory, so each one runs on a fresh module graph.
async function freshI18n() {
  const [context, registry] = await Promise.all([import('./context'), import('./registry')])

  return { ...context, ...registry }
}

type FreshI18n = Awaited<ReturnType<typeof freshI18n>>

function Probe({ i18n, target }: { i18n: FreshI18n; target: Locale }) {
  const { locale, setLocale, t } = i18n.useI18n()

  return (
    <div>
      <p data-testid="locale">{locale}</p>
      <p data-testid="label">{t.language.label}</p>
      <button onClick={() => void setLocale(target)} type="button">
        switch
      </button>
    </div>
  )
}

describe('bundled catalogs load on demand', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  afterEach(() => {
    cleanup()
    vi.doUnmock('./de')
    vi.restoreAllMocks()
  })

  it('resolves English for a locale until its chunk lands, then the locale itself', async () => {
    const i18n = await freshI18n()

    expect(i18n.isLocaleCatalogReady('fr')).toBe(false)
    expect(i18n.resolveTranslations('fr', 'classic').language.label).toBe('Language')

    const version = i18n.$appLocaleVersion.get()
    await i18n.ensureLocaleCatalog('fr')

    expect(i18n.isLocaleCatalogReady('fr')).toBe(true)
    expect(i18n.$appLocaleVersion.get()).toBeGreaterThan(version)
    expect(i18n.resolveTranslations('fr', 'classic').language.label).toBe('Langue')
    // The redesign overlay arrives with its locale rather than staying on the English slice.
    expect(i18n.resolveTranslations('fr', 'redesign')).not.toBe(i18n.resolveTranslations('fr', 'classic'))
  })

  it('treats a language only a pack provides as ready, since it merges over English', async () => {
    const i18n = await freshI18n()

    expect(i18n.isLocaleCatalogReady('pl')).toBe(true)
  })

  it('keeps the current language on screen until the next one has loaded', async () => {
    const i18n = await freshI18n()
    await i18n.ensureLocaleCatalog('fr')

    render(
      <i18n.I18nProvider configClient={null} initialLocale="fr">
        <Probe i18n={i18n} target="de" />
      </i18n.I18nProvider>
    )

    expect(screen.getByTestId('label').textContent).toBe('Langue')

    fireEvent.click(screen.getByRole('button', { name: 'switch' }))

    // Never English in between: the German chunk is still in flight.
    expect(screen.getByTestId('locale').textContent).toBe('fr')
    expect(screen.getByTestId('label').textContent).toBe('Langue')

    await waitFor(() => expect(screen.getByTestId('locale').textContent).toBe('de'))
    expect(screen.getByTestId('label').textContent).toBe('Sprache')
  })

  it('switches to a locale whose chunk fails to load, on English strings', async () => {
    vi.doMock('./de', () => {
      throw new Error('chunk missing')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const i18n = await freshI18n()

    render(
      <i18n.I18nProvider configClient={null}>
        <Probe i18n={i18n} target="de" />
      </i18n.I18nProvider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'switch' }))

    await waitFor(() => expect(screen.getByTestId('locale').textContent).toBe('de'))
    expect(screen.getByTestId('label').textContent).toBe('Language')
  })
})
