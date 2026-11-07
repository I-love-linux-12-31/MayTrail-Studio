import { useEffect, useState } from 'react'
import type { AppInfo, GpxImportReport } from '@shared/ipc'
import { MapView, type MapOverlay } from './components/MapView'
import { GpxImportDialog } from './components/GpxImportDialog'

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
  const [importOpen, setImportOpen] = useState(false)
  const [overlays, setOverlays] = useState<MapOverlay[]>([])

  useEffect(() => {
    window.maytrail
      .getAppInfo()
      .then(setInfo)
      .catch((reason: unknown) => setError(String(reason)))
  }, [])

  // Показ загруженных треков на карте — временная проверка импорта (ФТ-09);
  // полноценное сравнение с архивом появится вместе с ФТ-10.
  function handleImportClosed(report: GpxImportReport | null): void {
    setImportOpen(false)
    if (report === null) return
    const imported: MapOverlay[] = []
    for (const file of report.files) {
      for (const route of file.routes) {
        if (route.imported && route.routeId !== null && route.geometry !== null) {
          imported.push({
            id: route.routeId,
            name: route.name,
            year: route.year,
            coordinates: route.geometry.coordinates
          })
        }
      }
    }
    setOverlays(imported)
  }

  return (
    <div className="app">
      <header className="app__header">
        <h1 className="app__title">MayTrail Studio</h1>
        <span className="app__subtitle">Разработка маршрутов «Майской прогулки»</span>
        <button type="button" className="btn app__import" onClick={() => setImportOpen(true)}>
          Импорт GPX…
        </button>
      </header>
      <main className="app__map">
        <MapView overlays={overlays} />
      </main>
      <footer className="app__status">{info ? formatInfo(info) : (error ?? 'Загрузка…')}</footer>
      {importOpen && <GpxImportDialog onClose={handleImportClosed} />}
    </div>
  )
}
