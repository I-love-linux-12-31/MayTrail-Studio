import { createContext, useContext } from 'react'
import type { AppInfo, AppSettings, AppSettingsPatch } from '@shared/ipc'

// Навигация между экранами и общие данные рабочей области (после входа).

export type SettingsSection = 'speeds' | 'snap' | 'osm' | 'cache' | 'offline' | 'password' | 'backup' | 'appearance' | 'about'

export type Screen =
  | { name: 'routes' }
  | { name: 'editor'; routeId: number }
  | { name: 'compare'; routeId: number | null; archiveId?: number; variantId: number | null; startSnap?: { segmentId: number; variantId: number | null } }
  | { name: 'settings'; section: SettingsSection | null; back: Screen }

export interface WorkspaceApi {
  appInfo: AppInfo | null
  /** null — настройки ещё загружаются. */
  settings: AppSettings | null
  /** Сохраняет часть настроек; ошибка проверки в основном процессе — исключение. */
  saveSettings: (patch: AppSettingsPatch) => Promise<AppSettings>
  /** Перечитывает настройки из основного процесса (после сохранения или восстановления копии). */
  refreshSettings: () => Promise<void>
  navigate: (screen: Screen) => void
  /** Настройки с возвратом на текущий экран. */
  openSettings: (section?: SettingsSection) => void
  /** Задан ли пароль входа; без пароля блокировки нет (ФТ-12). */
  hasPassword: boolean
  /** Пароль задан или отключён в настройках. */
  passwordChanged: (hasPassword: boolean) => void
  /** Блокировка; без пароля ничего не делает. */
  lock: () => void
}

export const WorkspaceContext = createContext<WorkspaceApi | null>(null)

export function useWorkspace(): WorkspaceApi {
  const api = useContext(WorkspaceContext)
  if (api === null) throw new Error('useWorkspace вне Workspace')
  return api
}
