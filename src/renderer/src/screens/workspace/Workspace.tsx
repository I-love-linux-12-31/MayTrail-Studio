import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AppInfo, AppSettings, AppSettingsPatch } from '@shared/ipc'
import { useToasts } from '../../components/Toasts'
import { describeError } from '../../lib/format'
import { CompareScreen } from '../compare/CompareScreen'
import { EditorScreen } from '../editor/EditorScreen'
import { RoutesScreen } from '../routes/RoutesScreen'
import { SettingsScreen } from '../settings/SettingsScreen'
import { WorkspaceContext, type Screen, type SettingsSection, type WorkspaceApi } from './WorkspaceContext'

// Рабочая область после входа: экраны «Маршруты», «Редактор», «Сравнение с
// архивом», «Настройки» (ТЗ 6.1) и общие для них настройки.

interface WorkspaceProps {
  appInfo: AppInfo | null
  /** Задан ли пароль входа: без него блокировки нет. */
  hasPassword: boolean
  onLock: () => void
  /** Пароль задан или отключён в настройках. */
  onPasswordChanged: (hasPassword: boolean) => void
}

export function Workspace({ appInfo, hasPassword, onLock, onPasswordChanged }: WorkspaceProps) {
  const toasts = useToasts()
  const [screen, setScreen] = useState<Screen>({ name: 'routes' })
  const [settings, setSettings] = useState<AppSettings | null>(null)

  useEffect(() => {
    window.maytrail
      .getSettings()
      .then(setSettings)
      .catch((reason: unknown) => {
        toasts.show({ kind: 'error', text: `Настройки не загрузились: ${describeError(reason)}` })
      })
  }, [toasts])

  // Ctrl+L — заблокировать приложение (то же, что кнопка с замком). Без пароля
  // блокировки нет.
  useEffect(() => {
    if (!hasPassword) return
    function onKeyDown(event: KeyboardEvent): void {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.code === 'KeyL') {
        event.preventDefault()
        onLock()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [hasPassword, onLock])

  const saveSettings = useCallback(async (patch: AppSettingsPatch): Promise<AppSettings> => {
    const updated = await window.maytrail.updateSettings(patch)
    setSettings(updated)
    return updated
  }, [])

  const refreshSettings = useCallback(async (): Promise<void> => {
    setSettings(await window.maytrail.getSettings())
  }, [])

  const api = useMemo<WorkspaceApi>(
    () => ({
      appInfo,
      settings,
      saveSettings,
      refreshSettings,
      navigate: setScreen,
      openSettings: (section?: SettingsSection) =>
        setScreen(current => ({
          name: 'settings',
          section: section ?? null,
          // Из настроек в настройки не возвращаемся.
          back: current.name === 'settings' ? current.back : current
        })),
      hasPassword,
      passwordChanged: onPasswordChanged,
      lock: onLock
    }),
    [appInfo, settings, saveSettings, refreshSettings, hasPassword, onPasswordChanged, onLock]
  )

  return <WorkspaceContext.Provider value={api}>{renderScreen(screen)}</WorkspaceContext.Provider>
}

function renderScreen(screen: Screen) {
  switch (screen.name) {
    case 'routes':
      return <RoutesScreen />
    case 'editor':
      return <EditorScreen key={screen.routeId} routeId={screen.routeId} />
    case 'compare':
      return <CompareScreen startSnap={screen.startSnap} archiveId={screen.archiveId} key={screen.routeId} routeId={screen.routeId} variantId={screen.variantId} />
    case 'settings':
      return <SettingsScreen section={screen.section} back={screen.back} />
  }
}
