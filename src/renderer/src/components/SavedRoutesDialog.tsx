import { useEffect, useRef, useState } from 'react'
import type { MapRoute } from '@shared/ipc'
import type { Route } from '@shared/model'

const ROUTES_PER_PAGE = 8

interface SavedRoutesDialogProps {
  onClose: () => void
  onOpen: (route: MapRoute) => void
  onDelete: (id: number) => void
}

export function SavedRoutesDialog({ onClose, onOpen, onDelete }: SavedRoutesDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const [routes, setRoutes] = useState<Route[] | null>(null)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [deleteTarget, setDeleteTarget] = useState<Route | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const query = search.trim().toLowerCase()
  const matchingRoutes = routes?.filter(route =>
    route.name.toLowerCase().includes(query) || String(route.year) === query
  ) ?? []
  const pageCount = Math.max(1, Math.ceil(matchingRoutes.length / ROUTES_PER_PAGE))
  const currentPage = Math.min(page, pageCount)
  const first = (currentPage - 1) * ROUTES_PER_PAGE
  const visibleRoutes = matchingRoutes.slice(first, first + ROUTES_PER_PAGE)
  const canSearch = deleteTarget === null && routes !== null && routes.length > 0

  useEffect(() => {
    const dialog = dialogRef.current
    dialog?.showModal()
    let active = true
    window.maytrail.listRoutes().then(
      result => { if (active) setRoutes(result) },
      () => { if (active) setError('Не удалось загрузить список маршрутов.') }
    )
    return () => {
      active = false
      dialog?.close()
    }
  }, [])

  useEffect(() => {
    const target = canSearch ? searchRef.current : closeButtonRef.current
    target?.focus()
  }, [canSearch])

  function changePage(next: number): void {
    setPage(next)
    bodyRef.current?.scrollTo(0, 0)
  }

  async function openRoute(id: number): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      onOpen(await window.maytrail.loadRoute(id))
    } catch {
      setError('Не удалось показать маршрут на карте.')
    } finally {
      setBusy(false)
    }
  }

  async function deleteRoute(): Promise<void> {
    if (!deleteTarget) return
    const { id } = deleteTarget
    setBusy(true)
    setError(null)
    try {
      await window.maytrail.deleteRoute(id)
      setRoutes(current => current?.filter(route => route.id !== id) ?? null)
      onDelete(id)
      setDeleteTarget(null)
    } catch {
      setError('Не удалось удалить маршрут.')
    } finally {
      setBusy(false)
    }
  }

  function close(): void {
    if (deleteTarget) {
      setDeleteTarget(null)
      setError(null)
    } else {
      onClose()
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="modal routes-dialog"
      aria-labelledby="saved-routes-title"
      onCancel={event => {
        event.preventDefault()
        if (!busy) close()
      }}
    >
      <div id="saved-routes-title" className="modal__header">
        {deleteTarget ? 'Удалить маршрут?' : 'Сохранённые маршруты'}
      </div>
      {canSearch && (
        <label className="routes-dialog__search">
          Поиск по названию или году
          <input
            ref={searchRef}
            type="search"
            value={search}
            disabled={busy}
            onChange={event => {
              setSearch(event.target.value)
              changePage(1)
            }}
          />
        </label>
      )}
      <div ref={bodyRef} className="modal__body">
        {deleteTarget ? (
          <p className="routes-dialog__message">
            Удалить «{deleteTarget.name}» ({deleteTarget.year}, № {deleteTarget.id}) и все его варианты?
          </p>
        ) : routes === null ? (
          error === null && <p className="routes-dialog__message" role="status">Загрузка маршрутов…</p>
        ) : routes.length === 0 ? (
          <p className="routes-dialog__message">Сохранённых маршрутов пока нет. Добавьте маршрут через «Импорт GPX…».</p>
        ) : visibleRoutes.length === 0 ? (
          <p className="routes-dialog__message" role="status">По этому запросу маршруты не найдены.</p>
        ) : (
          <ul className="saved-routes">
            {visibleRoutes.map(route => (
              <li key={route.id} className="saved-routes__row">
                <div className="saved-routes__info">
                  <strong>{route.name}</strong>
                  <span>{route.year} · № {route.id}</span>
                </div>
                <button
                  type="button"
                  className="btn"
                  aria-label={`Открыть ${route.name}, № ${route.id}`}
                  disabled={busy}
                  onClick={() => void openRoute(route.id)}
                >
                  Открыть
                </button>
                <button
                  type="button"
                  className="btn btn--danger-text"
                  aria-label={`Удалить ${route.name}, № ${route.id}`}
                  disabled={busy}
                  onClick={() => {
                    setError(null)
                    setDeleteTarget(route)
                  }}
                >
                  Удалить
                </button>
              </li>
            ))}
          </ul>
        )}
        {error !== null && <div className="modal-error" role="alert">{error}</div>}
      </div>
      <div className="modal__footer">
        {canSearch && pageCount > 1 && (
          <nav className="routes-dialog__pagination" aria-label="Страницы списка маршрутов">
            <button
              type="button"
              className="btn"
              aria-label="Предыдущая страница"
              disabled={busy || currentPage === 1}
              onClick={() => changePage(currentPage - 1)}
            >
              Назад
            </button>
            <span role="status">Страница {currentPage} из {pageCount}</span>
            <button
              type="button"
              className="btn"
              aria-label="Следующая страница"
              disabled={busy || currentPage === pageCount}
              onClick={() => changePage(currentPage + 1)}
            >
              Далее
            </button>
          </nav>
        )}
        <button ref={closeButtonRef} type="button" className="btn" disabled={busy} onClick={close}>
          {deleteTarget ? 'Отмена' : 'Закрыть'}
        </button>
        {deleteTarget && (
          <button type="button" className="btn btn--danger" disabled={busy} onClick={() => void deleteRoute()}>
            {busy ? 'Удаление…' : 'Удалить'}
          </button>
        )}
      </div>
    </dialog>
  )
}
