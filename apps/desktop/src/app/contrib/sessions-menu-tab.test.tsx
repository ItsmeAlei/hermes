import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { I18nProvider, setRuntimeI18nLocale } from '@/i18n'
import { $sidebarNavMenuOpen, setSidebarNavMenuOpen, toggleSidebarNavMenuOpen } from '@/store/layout'

const { registry } = await import('@/contrib/registry')
await import('./controller')

import { SessionsMenuTabChevron, SessionsMenuTabTitle, sessionsMenuTabTitleText } from './sessions-menu-tab'

describe('sessions Menu tab dropdown', () => {
  it('labels the sessions pane as Menu in English and translates with locale', () => {
    const sessions = registry.getArea('panes').find(c => c.id === 'sessions')!
    const data = sessions.data as {
      tabTitle: () => React.ReactNode
      tabTitleText: () => string
      tabTrail?: () => React.ReactNode
      onActiveTabClick?: () => void
    }

    const enMarkup = renderToStaticMarkup(
      <I18nProvider configClient={null} initialLocale="en">
        {data.tabTitle()}
      </I18nProvider>
    )
    expect(enMarkup).toBe('Menu')

    setRuntimeI18nLocale('ru')
    try {
      const ruMarkup = renderToStaticMarkup(
        <I18nProvider configClient={null} initialLocale="ru">
          <SessionsMenuTabTitle />
        </I18nProvider>
      )
      expect(ruMarkup).toBe(sessionsMenuTabTitleText())
      expect(ruMarkup).not.toBe('Menu')
    } finally {
      setRuntimeI18nLocale('en')
    }
  })

  it('toggles $sidebarNavMenuOpen on active tab click and rotates chevron state', () => {
    const sessions = registry.getArea('panes').find(c => c.id === 'sessions')!
    const data = sessions.data as {
      tabTrail?: () => React.ReactNode
      onActiveTabClick?: () => void
    }

    expect(typeof data.onActiveTabClick).toBe('function')
    expect(typeof data.tabTrail).toBe('function')

    setSidebarNavMenuOpen(true)
    expect($sidebarNavMenuOpen.get()).toBe(true)
    expect(renderToStaticMarkup(<SessionsMenuTabChevron />)).toContain('rotate-0')

    data.onActiveTabClick?.()
    expect($sidebarNavMenuOpen.get()).toBe(false)
    expect(renderToStaticMarkup(<SessionsMenuTabChevron />)).toContain('-rotate-90')

    toggleSidebarNavMenuOpen()
    expect($sidebarNavMenuOpen.get()).toBe(true)
  })
})
