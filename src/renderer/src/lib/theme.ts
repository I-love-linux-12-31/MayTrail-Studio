import { useSyncExternalStore } from 'react'

// Оформление (макет S4): светлая, тёмная или как в системе, «карта в тёмной
// теме» и крупный интерфейс. Это настройки вида конкретного компьютера, а не
// данные маршрутов, поэтому они хранятся в localStorage и действуют уже на
// экране входа — до ввода пароля.

export type ThemePreference = 'light' | 'dark' | 'system'

const THEME_KEY = 'maytrail.theme'
const DARK_MAP_KEY = 'maytrail.darkMap'
const LARGE_UI_KEY = 'maytrail.largeUi'
/** Крупный интерфейс: шрифты, кнопки и панели на 15 % больше. */
const LARGE_UI_SCALE = 1.15
const DARK_QUERY = '(prefers-color-scheme: dark)'

interface ViewPreferences {
  theme: ThemePreference
  /** Приглушать подложку OSM в тёмной теме. */
  darkMap: boolean
  /** Крупный интерфейс (масштаб окна LARGE_UI_SCALE). */
  largeUi: boolean
}

let preferences: ViewPreferences = { theme: 'system', darkMap: true, largeUi: false }
const listeners = new Set<() => void>()

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    // Хранилище недоступно — настройка действует до перезапуска.
  }
}

function resolvedTheme(theme: ThemePreference): 'light' | 'dark' {
  if (theme !== 'system') return theme
  return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light'
}

function applyTheme(): void {
  document.documentElement.dataset.theme = resolvedTheme(preferences.theme)
  // Масштаб всего окна, как у браузерного «увеличить»: карта Leaflet получает
  // согласованные координаты щелчков, вёрстка остаётся той же.
  window.maytrail?.setInterfaceScale(preferences.largeUi ? LARGE_UI_SCALE : 1)
}

function update(patch: Partial<ViewPreferences>): void {
  preferences = { ...preferences, ...patch }
  applyTheme()
  listeners.forEach(listener => listener())
}

/**
 * Читает сохранённые настройки и применяет тему до первого рендера, чтобы не
 * мигал светлый фон; «как в системе» дальше следит за сменой темы ОС.
 */
export function initTheme(): void {
  const theme = readStorage(THEME_KEY)
  preferences = {
    theme: theme === 'light' || theme === 'dark' || theme === 'system' ? theme : 'system',
    darkMap: readStorage(DARK_MAP_KEY) !== '0',
    largeUi: readStorage(LARGE_UI_KEY) === '1'
  }
  applyTheme()
  window.matchMedia(DARK_QUERY).addEventListener('change', () => {
    if (preferences.theme === 'system') update({})
  })
}

export function setThemePreference(theme: ThemePreference): void {
  writeStorage(THEME_KEY, theme)
  update({ theme })
}

export function setDarkMapPreference(darkMap: boolean): void {
  writeStorage(DARK_MAP_KEY, darkMap ? '1' : '0')
  update({ darkMap })
}

export function setLargeUiPreference(largeUi: boolean): void {
  writeStorage(LARGE_UI_KEY, largeUi ? '1' : '0')
  update({ largeUi })
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Текущие настройки вида и итоговая тема (с учётом «как в системе»). */
export function useViewPreferences(): ViewPreferences & { resolved: 'light' | 'dark' } {
  const current = useSyncExternalStore(subscribe, () => preferences)
  return { ...current, resolved: resolvedTheme(current.theme) }
}
