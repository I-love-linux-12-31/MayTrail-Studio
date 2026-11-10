import { useEffect, useRef, useState } from 'react'
import type { AppInfo, GpxImportReport, MapRoute } from '@shared/ipc'
import { MapView } from './components/MapView'
import { GpxImportDialog } from './components/GpxImportDialog'
import { SavedRoutesDialog } from './components/SavedRoutesDialog'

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
  const [dialog, setDialog] = useState<'import' | 'routes' | null>(null)
  const [overlays, setOverlays] = useState<MapRoute[]>([])
  const menuRef = useRef<HTMLDetailsElement>(null)
  const menuButtonRef = useRef<HTMLElement>(null)

  useEffect(() => {
    window.maytrail
      .getAppInfo()
      .then(setInfo)
      .catch((reason: unknown) => setError(String(reason)))
  }, [])

  function openDialog(next: 'import' | 'routes'): void {
    if (menuRef.current) menuRef.current.open = false
    menuButtonRef.current?.focus()
    setDialog(next)
  }

  // Показ загруженных треков на карте — временная проверка импорта (ФТ-09);
  // полноценное сравнение с архивом появится вместе с ФТ-10.
  function handleImportClosed(report: GpxImportReport | null): void {
    setDialog(null)
    if (report === null) return
    const imported: MapRoute[] = []
    for (const file of report.files) {
      for (const route of file.routes) {
        if (route.imported && route.routeId !== null && route.geometry !== null) {
          imported.push({
            id: route.routeId,
            name: route.name,
            year: route.year,
            lines: [route.geometry.coordinates]
          })
        }
      }
    }
    setOverlays(imported)
  }

  function handleRouteOpened(route: MapRoute): void {
    setOverlays([route])
    setDialog(null)
  }

  function handleRouteDeleted(id: number): void {
    setOverlays(current => {
      const remaining = current.filter(route => route.id !== id)
      return remaining.length === current.length ? current : remaining
    })
  }

  return (
    <div className="app">
      <header className="app__header">
        <h1 className="app__title">MayTrail Studio</h1>
        <span className="app__subtitle">Разработка маршрутов «Майской прогулки»</span>
        <details
          ref={menuRef}
          className="route-menu"
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false
          }}
          onKeyDown={event => {
            if (event.key === 'Escape' && event.currentTarget.open) {
              event.currentTarget.open = false
              menuButtonRef.current?.focus()
            }
          }}
        >
          <summary ref={menuButtonRef} className="btn route-menu__toggle">
            Маршруты <span aria-hidden="true">▾</span>
          </summary>
          <div className="route-menu__items">
            <button type="button" onClick={() => openDialog('routes')}>Сохранённые маршруты…</button>
            <button type="button" onClick={() => openDialog('import')}>Импорт GPX…</button>
          </div>
        </details>
      </header>
      <main className="app__map">
        <MapView overlays={overlays} />
      </main>
      <footer className="app__status">{info ? formatInfo(info) : (error ?? 'Загрузка…')}</footer>
      {dialog === 'import' && <GpxImportDialog onClose={handleImportClosed} />}
      {dialog === 'routes' && (
        <SavedRoutesDialog
          onClose={() => setDialog(null)}
          onOpen={handleRouteOpened}
          onDelete={handleRouteDeleted}
        />
      )}
    </div>
  )
}
