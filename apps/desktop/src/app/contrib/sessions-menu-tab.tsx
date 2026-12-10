import { useStore } from '@nanostores/react'
import type { ReactElement } from 'react'

import { Codicon } from '@/components/ui/codicon'
import { useI18n } from '@/i18n'
import { getRuntimeI18nLocale } from '@/i18n/runtime'
import { cn } from '@/lib/utils'
import { $sidebarNavMenuOpen } from '@/store/layout'

const MENU_TAB_LABELS: Record<string, string> = {
  ar: 'القائمة',
  de: 'Menü',
  en: 'Menu',
  es: 'Menú',
  fr: 'Menu',
  ja: 'メニュー',
  ko: '메뉴',
  ru: 'Меню',
  zh: '菜单',
  'zh-hans': '菜单',
  'zh-hant': '選單'
}

export function menuTabLabelForLocale(locale: string): string {
  return MENU_TAB_LABELS[locale.toLowerCase()] ?? MENU_TAB_LABELS.en
}

export function sessionsMenuTabTitleText(): string {
  return menuTabLabelForLocale(getRuntimeI18nLocale())
}

export function SessionsMenuTabTitle(): ReactElement {
  const { locale } = useI18n()

  return <>{menuTabLabelForLocale(locale)}</>
}

export function SessionsMenuTabChevron(): ReactElement {
  const open = useStore($sidebarNavMenuOpen)

  return (
    <Codicon
      aria-hidden="true"
      className={cn('transition-transform duration-150', open ? 'rotate-0' : '-rotate-90')}
      name="chevron-down"
      size="0.6875rem"
    />
  )
}
