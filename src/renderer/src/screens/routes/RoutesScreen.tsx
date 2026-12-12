import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { RouteSummary } from '@shared/ipc'
import { RenameRouteDialog } from '../../components/RenameRouteDialog'
import { ActionDialog } from '../../components/ActionDialog'
import type { Route } from '@shared/model'
import { Icon } from '../../components/Icon'
import { Menu, useMenu, type MenuEntry } from '../../components/Menu'
import { useToasts } from '../../components/Toasts'
import { Button, EmptyState, IconButton, Logo } from '../../components/ui'
import { describeError, formatRouteKm, formatUpdatedAt, plural, variantLetter } from '../../lib/format'
import { backupAgeText, backupState } from '../../lib/backup'
import { useWorkspace } from '../workspace/WorkspaceContext'
import { ArchivePanel } from './ArchivePanel'
import { GpxImportDialog } from './GpxImportDialog'
import { NewRouteDialog } from './NewRouteDialog'
import { useRouteExport } from './useRouteExport'

// Экран «Маршруты» (ФТ-05, ФТ-09; макеты R1–R4): маршруты в работе, архив по
// годам, создание и импорт.

export function RoutesScreen() {
  const workspace = useWorkspace()
  const exportRoute = useRouteExport()
  const toasts = useToasts()
  const menu = useMenu()
  const [summaries, setSummaries] = useState<RouteSummary[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'new' | 'importWork' | 'importArchive' | null>(null)
  const [yearTarget, setYearTarget] = useState<Route | null>(null)
  const [source, setSource] = useState<Route>()
  const [action, setAction] = useState<{ kind: 'rename'; route: Route } | { kind: 'archive' | 'delete'; route: Route } | null>(null)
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
  const backup = workspace.settings === null ? null : backupState(workspace.settings)

  function openEditor(routeId: number): void {
    workspace.navigate({ name: 'editor', routeId })
  }

  function compareArchive(archiveId: number): void {
    const working = current.find(item => item.route.id === selectedId) ?? current[0]
    workspace.navigate({ name: 'compare', archiveId, routeId: working?.route.id ?? null,
      variantId: working?.variants.find(v => v.status === 'approved')?.id ?? null })
  }

  function routeMenu(summary: RouteSummary): MenuEntry[] {
    const { route } = summary
    return [
      { label: 'Открыть', icon: 'arrowRight', shortcut: 'Enter', onSelect: () => openEditor(route.id) },
      { label: 'Переименовать', icon: 'pencil', shortcut: 'F2', onSelect: () => setAction({ kind: 'rename', route }) },
      { label: 'Дублировать', icon: 'copy', shortcut: 'Ctrl+D', onSelect: () => { setSource(route); setDialog('new') } },
      { label: 'Экспорт…', icon: 'download', onSelect: () => void exportRoute(route.id) },
      { kind: 'separator' },
      {
        label: 'Перенести в архив',
        icon: 'archive',
        onSelect: () => setAction({ kind: 'archive', route })
      },
      { kind: 'separator' },
      {
        label: 'Удалить маршрут',
        icon: 'trash',
        shortcut: 'Del',
        danger: true,
        onSelect: () => setAction({ kind: 'delete', route })
      }
    ]
  }

  function onRowKeyDown(event: KeyboardEvent<HTMLTableRowElement>, summary: RouteSummary): void {
    if (event.key === 'Enter') openEditor(summary.route.id)
    else if (event.key === 'F2') setAction({ kind: 'rename', route: summary.route })
    else if (event.key === 'Delete') setAction({ kind: 'delete', route: summary.route })
    else if ((event.ctrlKey || event.metaKey) && event.code === 'KeyD') {
      event.preventDefault()
      setSource(summary.route)
      setDialog('new')
    } else if (event.key === 'ContextMenu') menu.openBelow(event.currentTarget, routeMenu(summary))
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
        <Button icon="fileUp" onClick={() => setDialog('importWork')}>
          Импорт GPX
        </Button>
        <Button variant="primary" icon="plus" onClick={() => { setSource(undefined); setDialog('new') }}>
          Новый маршрут
        </Button>
        <IconButton icon="settings" label="Настройки" onClick={() => workspace.openSettings()} />
        {workspace.hasPassword && <IconButton icon="lock" label="Заблокировать (Ctrl+L)" onClick={workspace.lock} />}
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
                через «Импорт в архив».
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

          <button
            type="button"
            className={`backup-card${backup?.overdue ? ' backup-card--overdue' : ''}`}
            onClick={() => workspace.openSettings('backup')}
          >
            <Icon name={backup?.overdue ? 'alertTriangle' : 'save'} size={16} />
            <span>
              <span className="backup-card__title">
                Резервная копия:{' '}
                {backup === null ? '…' : backup.ageDays === null ? 'ещё не создавалась' : backupAgeText(backup.ageDays)}
              </span>
              <span className="backup-card__text">
                Один файл — все маршруты, архив и настройки. Храните копию вне этого компьютера.
              </span>
            </span>
          </button>
        </main>

        <ArchivePanel
          archive={summaries === null ? null : archive}
          onImport={() => setDialog('importArchive')}
          onOpen={openEditor}
          onYear={track => setYearTarget(track.route)}
          onDelete={({ route }) => setAction({ kind: 'delete', route })}
          onCompare={compareArchive}
          onExport={routeId => void exportRoute(routeId)}
          onAligned={(track, aligned) => {
            window.maytrail.manageRoute(track.route.id, { kind: 'aligned', value: aligned })
              .then(load, (reason: unknown) => toasts.show({ kind: 'error', text: describeError(reason) }))
          }}
        />
      </div>

      {menu.menu !== null && <Menu {...menu.menu} onClose={menu.close} />}
      {dialog === 'new' && <NewRouteDialog archive={archive.map(r => r.route)} sources={current.map(r => r.route)} initialSource={source} onCreated={openEditor} onClose={() => setDialog(null)} />}
      {yearTarget && <ActionDialog title="Исправить год" inputLabel="Год" initialName={String(yearTarget.year)}
        submitLabel="Сохранить" onClose={() => setYearTarget(null)} onSubmit={async value => {
          await window.maytrail.manageRoute(yearTarget.id, { kind: 'year', year: Number(value) })
          load()
        }}><p>{yearTarget.name}</p></ActionDialog>}
      {action?.kind === 'rename' && <RenameRouteDialog route={action.route} onSaved={load} onClose={() => setAction(null)} />}
      {action && action.kind !== 'rename' && <ActionDialog
        title={action.kind === 'delete'
          ? (action.route.isArchive ? 'Удалить трек из архива?' : 'Удалить маршрут?')
          : 'Перенести маршрут в архив?'}
        submitLabel={action.kind === 'delete' ? 'Удалить' : 'Перенести'}
        onClose={() => setAction(null)}
        onSubmit={async () => {
          await window.maytrail.manageRoute(action.route.id, { kind: action.kind })
          load()
        }}>
        <p>{action.route.name} · {action.route.year}</p>
      </ActionDialog>}
      {(dialog === 'importWork' || dialog === 'importArchive') && (
        <GpxImportDialog
          defaultDestination={dialog === 'importWork' ? 'work' : 'archive'}
          onCompare={compareArchive}
          onOpenEditor={openEditor}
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
          `${variantLetter(approvedIndex)} · ${formatRouteKm(approved.lengthM)} км`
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
