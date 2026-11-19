import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { RouteSummary } from '@shared/ipc'
import { Icon } from '../../components/Icon'
import { Menu, useMenu, type MenuEntry } from '../../components/Menu'
import { useToasts } from '../../components/Toasts'
import { Button, EmptyState, IconButton, Logo } from '../../components/ui'
import { describeError, formatKm, formatUpdatedAt, plural, variantLetter } from '../../lib/format'
import { useWorkspace } from '../workspace/WorkspaceContext'
import { ArchivePanel } from './ArchivePanel'
import { GpxImportDialog } from './GpxImportDialog'
import { NewRouteDialog } from './NewRouteDialog'
import { useRouteExport } from './useRouteExport'

// Экран «Маршруты» (ФТ-05, ФТ-09; макеты R1–R4): маршруты в работе, архив по
// годам, создание и импорт.

export function RoutesScreen() {
  const workspace = useWorkspace()
  const toasts = useToasts()
  const exportRoute = useRouteExport()
  const menu = useMenu()
  const [summaries, setSummaries] = useState<RouteSummary[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'new' | 'import' | null>(null)
  const [selectedId, setSelectedId] = useState<number | null>(null)

  const load = useCallback(() => {
    window.maytrail
      .getRoutesOverview()
      .then(list => {
        setSummaries(list)
        setLoadError(null)
      })
      .catch((reason: unknown) => setLoadError(describeError(reason)))
  }, [])

  useEffect(load, [load])

  const current = useMemo(() => summaries?.filter(item => !item.route.isArchive) ?? [], [summaries])
  const archive = useMemo(() => summaries?.filter(item => item.route.isArchive) ?? [], [summaries])
  const archiveYears = new Set(archive.map(item => item.route.year)).size

  function openEditor(routeId: number): void {
    workspace.navigate({ name: 'editor', routeId })
  }

  function routeMenu(summary: RouteSummary): MenuEntry[] {
    const { route } = summary
    return [
      { label: 'Открыть', icon: 'arrowRight', shortcut: 'Enter', onSelect: () => openEditor(route.id) },
      { label: 'Переименовать', icon: 'pencil', shortcut: 'F2', onSelect: () => toasts.notImplemented('Переименовать') },
      { label: 'Дублировать', icon: 'copy', shortcut: 'Ctrl+D', onSelect: () => toasts.notImplemented('Дублировать') },
      { label: 'Экспорт…', icon: 'download', onSelect: () => void exportRoute(route.id) },
      { kind: 'separator' },
      {
        label: 'Перенести в архив',
        icon: 'archive',
        onSelect: () => toasts.notImplemented('Перенести в архив')
      },
      { kind: 'separator' },
      {
        label: 'Удалить маршрут',
        icon: 'trash',
        shortcut: 'Del',
        danger: true,
        onSelect: () => toasts.notImplemented('Удалить маршрут')
      }
    ]
  }

  function onRowKeyDown(event: KeyboardEvent<HTMLTableRowElement>, summary: RouteSummary): void {
    if (event.key === 'Enter') openEditor(summary.route.id)
    else if (event.key === 'F2') toasts.notImplemented('Переименовать')
    else if (event.key === 'Delete') toasts.notImplemented('Удалить маршрут')
    else if (event.key === 'ContextMenu') menu.openBelow(event.currentTarget, routeMenu(summary))
  }

  function onRowContextMenu(event: MouseEvent, summary: RouteSummary): void {
    event.preventDefault()
    setSelectedId(summary.route.id)
    menu.openAt(event.clientX, event.clientY, routeMenu(summary))
  }

  return (
    <div className="routes-screen">
      <header className="app-header">
        <Logo />
        <div className="app-header__spacer" />
        <Button icon="fileUp" onClick={() => setDialog('import')}>
          Импорт GPX
        </Button>
        <Button variant="primary" icon="plus" onClick={() => setDialog('new')}>
          Новый маршрут
        </Button>
        <IconButton icon="settings" label="Настройки" onClick={() => workspace.openSettings()} />
        <IconButton icon="lock" label="Заблокировать (Ctrl+L)" onClick={workspace.lock} />
      </header>

      <div className="routes-body">
        <main className="routes-main">
          <h1 className="page-title">Маршруты</h1>
          <p className="page-subtitle">
            {summaries === null
              ? 'Загрузка…'
              : `${current.length} в работе · архив: ${archiveYears} ${plural(archiveYears, 'год', 'года', 'лет')}, ${archive.length} ${plural(archive.length, 'трек', 'трека', 'треков')} · данные на этом компьютере`}
          </p>

          {loadError !== null ? (
            <div className="routes-section">
              <EmptyState icon="xCircle">Не удалось загрузить маршруты: {loadError}</EmptyState>
            </div>
          ) : summaries !== null && current.length === 0 ? (
            <div className="routes-section">
              <EmptyState icon="route">
                Маршрутов в работе пока нет. Создайте новый маршрут или загрузите треки прошлых лет в архив
                через «Импорт GPX».
              </EmptyState>
            </div>
          ) : (
            <table className="data-table routes-section">
              <thead>
                <tr>
                  <th>Название</th>
                  <th>Год</th>
                  <th>Варианты</th>
                  <th>Утверждённый</th>
                  <th>Изменён</th>
                  <th aria-label="Действия" />
                </tr>
              </thead>
              <tbody>
                {current.map(summary => (
                  <RouteRow
                    key={summary.route.id}
                    summary={summary}
                    selected={selectedId === summary.route.id}
                    onSelect={() => setSelectedId(summary.route.id)}
                    onOpen={() => openEditor(summary.route.id)}
                    onKeyDown={event => onRowKeyDown(event, summary)}
                    onContextMenu={event => onRowContextMenu(event, summary)}
                    onMenuButton={element => {
                      setSelectedId(summary.route.id)
                      menu.openBelow(element, routeMenu(summary))
                    }}
                  />
                ))}
              </tbody>
            </table>
          )}

          <p className="routes-hint">
            <Icon name="info" size={14} />
            Двойной щелчок или Enter — открыть в редакторе. Правая кнопка — меню.
          </p>

          <button type="button" className="backup-card" onClick={() => workspace.openSettings('backup')}>
            <Icon name="save" size={16} />
            <span>
              <span className="backup-card__title">Резервная копия: ещё не создавалась</span>
              <span className="backup-card__text">
                Один файл — все маршруты, архив и настройки. Храните копию вне этого компьютера.
              </span>
            </span>
          </button>
        </main>

        <ArchivePanel
          archive={summaries === null ? null : archive}
          onImport={() => setDialog('import')}
          onOpen={openEditor}
          onExport={routeId => void exportRoute(routeId)}
        />
      </div>

      {menu.menu !== null && <Menu {...menu.menu} onClose={menu.close} />}
      {dialog === 'new' && <NewRouteDialog onCreated={openEditor} onClose={() => setDialog(null)} />}
      {dialog === 'import' && (
        <GpxImportDialog
          onClose={imported => {
            setDialog(null)
            if (imported) load()
          }}
        />
      )}
    </div>
  )
}

interface RouteRowProps {
  summary: RouteSummary
  selected: boolean
  onSelect: () => void
  onOpen: () => void
  onKeyDown: (event: KeyboardEvent<HTMLTableRowElement>) => void
  onContextMenu: (event: MouseEvent) => void
  onMenuButton: (element: HTMLElement) => void
}

function RouteRow({ summary, selected, onSelect, onOpen, onKeyDown, onContextMenu, onMenuButton }: RouteRowProps) {
  const { route, variants } = summary
  const approvedIndex = variants.findIndex(variant => variant.status === 'approved')
  const approved = approvedIndex >= 0 ? variants[approvedIndex] : undefined
  const letters = variants.map((_, index) => variantLetter(index)).join(' ')

  return (
    <tr
      className={`data-table__row${selected ? ' data-table__row--selected' : ''}`}
      tabIndex={0}
      onClick={onSelect}
      onFocus={onSelect}
      onDoubleClick={onOpen}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
    >
      <td>
        <div className="route-name">
          <Icon name="route" size={16} className="route-name__icon" />
          <div>
            <div className="route-name__title">{route.name}</div>
            <div className="route-name__subtitle">
              {variants.length === 0 ? 'Нет вариантов' : approved !== undefined ? 'Есть утверждённый' : 'Черновик'}
            </div>
          </div>
        </div>
      </td>
      <td className="mono">{route.year}</td>
      <td className="mono">{variants.length === 0 ? '—' : `${variants.length} · ${letters}`}</td>
      <td className="mono">
        {approved !== undefined ? (
          `${variantLetter(approvedIndex)} · ${formatKm(approved.lengthM)} км`
        ) : (
          <span className="muted">— не выбран</span>
        )}
      </td>
      <td className="muted">{formatUpdatedAt(route.updatedAt)}</td>
      <td className="data-table__actions">
        <IconButton
          icon="moreHorizontal"
          label="Меню маршрута"
          className="row-menu-btn"
          onClick={event => {
            event.stopPropagation()
            onMenuButton(event.currentTarget)
          }}
        />
      </td>
    </tr>
  )
}
