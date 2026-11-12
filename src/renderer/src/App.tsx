import { useCallback, useEffect, useState } from 'react'
import type { AuthStatus } from '@shared/auth'
import type { AppInfo } from '@shared/ipc'
import { ToastProvider } from './components/Toasts'
import { Callout } from './components/ui'
import { describeError } from './lib/format'
import { AuthScreen } from './screens/auth/AuthScreen'
import { Workspace } from './screens/workspace/Workspace'

// Корень интерфейса: до входа по паролю — только экран входа (ФТ-12). После
// блокировки рабочая область размонтируется целиком, вместе со всеми
// загруженными в интерфейс данными маршрутов.

export function App() {
  const [status, setStatus] = useState<AuthStatus | null>(null)
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [startupError, setStartupError] = useState<string | null>(null)

  const refreshStatus = useCallback(() => {
    window.maytrail
      .getAuthStatus()
      .then(setStatus)
      .catch((reason: unknown) => setStartupError(describeError(reason)))
  }, [])

  useEffect(() => {
    refreshStatus()
    window.maytrail
      .getAppInfo()
      .then(setAppInfo)
      .catch(() => {
        // Версия на экране входа не критична.
      })
  }, [refreshStatus])

  const lock = useCallback(() => {
    // Экран блокируется в любом случае: даже если основной процесс не ответил,
    // данные из интерфейса должны исчезнуть.
    window.maytrail
      .lock()
      .catch(() => undefined)
      .finally(() => setStatus(current => (current === null ? current : { ...current, unlocked: false })))
  }, [])

  if (startupError !== null) {
    return (
      <div className="startup-error">
        <Callout kind="danger">Не удалось открыть данные приложения: {startupError}</Callout>
      </div>
    )
  }
  if (status === null) return <div className="app-loading" />

  return (
    <ToastProvider>
      {status.unlocked ? (
        <Workspace appInfo={appInfo} onLock={lock} />
      ) : (
        <AuthScreen
          hasPassword={status.hasPassword}
          version={appInfo?.version ?? null}
          onUnlocked={() => setStatus({ hasPassword: true, unlocked: true })}
          onStale={refreshStatus}
        />
      )}
    </ToastProvider>
  )
}
