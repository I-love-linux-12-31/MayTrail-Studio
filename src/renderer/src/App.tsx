import { useEffect, useState } from 'react'
import type { AppInfo } from '@shared/ipc'
import { MapView } from './components/MapView'

function formatInfo(info: AppInfo): string {
  return [
    `v${info.version}`,
    `Electron ${info.electron}`,
    `Chromium ${info.chrome}`,
    `Node ${info.node}`,
    `SQLite ${info.sqlite}`,
    `${info.platform}-${info.arch}`
  ].join(' · ')
}

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    window.maytrail
      .getAppInfo()
      .then(setInfo)
      .catch((reason: unknown) => setError(String(reason)))
  }, [])

  return (
    <div className="app">
      <header className="app__header">
        <h1 className="app__title">MayTrail Studio</h1>
        <span className="app__subtitle">Разработка маршрутов «Майской прогулки»</span>
      </header>
      <main className="app__map">
        <MapView />
      </main>
      <footer className="app__status">{info ? formatInfo(info) : (error ?? 'Загрузка…')}</footer>
    </div>
  )
}
