import { useMemo, useState, type MouseEvent } from 'react'
import type { RouteSummary } from '@shared/ipc'
import { Icon } from '../../components/Icon'
import { Menu, useMenu } from '../../components/Menu'
import { EmptyState } from '../../components/ui'
import { formatRouteKm, plural } from '../../lib/format'

// Архив по годам (ФТ-09, макет R1): поиск по году и названию, группы лет
// раскрываются, трек открывается двойным щелчком.

interface ArchivePanelProps {
  /** null — список ещё загружается. */
  archive: RouteSummary[] | null
  onImport: () => void
  onOpen: (routeId: number) => void
  onYear: (track: RouteSummary) => void
  onDelete: (track: RouteSummary) => void
  onCompare: (id: number) => void
  onExport: (routeId: number) => void
  /** Поставить или снять отметку «выровнен» (ФТ-10). */
  onAligned: (track: RouteSummary, aligned: boolean) => void
}

type ArchiveFilter = 'all' | 'aligned' | 'unmatched'

interface YearGroup {
  year: number
  tracks: RouteSummary[]
}

export function ArchivePanel({ archive, onImport, onOpen, onExport, onYear, onCompare, onDelete, onAligned }: ArchivePanelProps) {
  const menu = useMenu()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<ArchiveFilter>('all')
  // null — раскрыт только самый свежий год (как в макете).
  const [expanded, setExpanded] = useState<Set<number> | null>(null)

  const groups = useMemo(() => groupByYear(filterTracks(archive ?? [], query, filter)), [archive, query, filter])
  const searching = query.trim() !== ''
  const expandedYears = expanded ?? new Set(groups.length > 0 ? [groups[0].year] : [])

  function toggleYear(year: number): void {
    const next = new Set(expandedYears)
    if (next.has(year)) next.delete(year)
    else next.add(year)
    setExpanded(next)
  }

  function onTrackContextMenu(event: MouseEvent, track: RouteSummary): void {
    event.preventDefault()
    menu.openAt(event.clientX, event.clientY, [
      { label: 'Открыть в редакторе', icon: 'arrowRight', onSelect: () => onOpen(track.route.id) },
      {
        label: 'Сравнить с текущим маршрутом',
        icon: 'history',
        onSelect: () => onCompare(track.route.id)
      },
      { label: 'Экспорт…', icon: 'download', onSelect: () => onExport(track.route.id) },
      { label: 'Исправить год…', icon: 'pencil', onSelect: () => onYear(track) },
      track.route.alignedAt === null
        ? { label: 'Отметить выровненным', icon: 'checkCircle', onSelect: () => onAligned(track, true) }
        : { label: 'Снять отметку «выровнен»', icon: 'xCircle', onSelect: () => onAligned(track, false) },
      { kind: 'separator' },
      {
        label: 'Удалить из архива',
        icon: 'trash',
        danger: true,
        onSelect: () => onDelete(track)
      }
    ])
  }

  return (
    <aside className="archive-panel">
      <div className="archive-panel__head">
        <div className="archive-panel__title-row">
          <h2 className="archive-panel__title">Архив по годам</h2>
          <button type="button" className="link-btn" onClick={onImport}>
            <Icon name="fileUp" size={15} />
            Импорт в архив
          </button>
        </div>
        <input
          className="input"
          type="search"
          placeholder="Год или название…"
          value={query}
          onChange={event => setQuery(event.target.value)}
        />
        <div className="segmented">
          <FilterButton active={filter === 'all'} onClick={() => setFilter('all')}>
            Все
          </FilterButton>
          <FilterButton active={filter === 'aligned'} onClick={() => setFilter(filter === 'aligned' ? 'all' : 'aligned')}>
            Выровнены
          </FilterButton>
          <FilterButton active={filter === 'unmatched'} onClick={() => setFilter(filter === 'unmatched' ? 'all' : 'unmatched')}>
            Есть несопоставленные
          </FilterButton>
        </div>
      </div>

      <div className="archive-panel__list">
        {archive === null ? (
          <p className="archive-panel__note">Загрузка…</p>
        ) : archive.length === 0 ? (
          <EmptyState icon="archive">
            Архив пуст. Загрузите треки прошлых лет через «Импорт в архив» — каждый трек станет записью своего
            года.
          </EmptyState>
        ) : groups.length === 0 ? (
          <p className="archive-panel__note">Ничего не найдено</p>
        ) : (
          groups.map(group => {
            const open = searching || expandedYears.has(group.year)
            const unmatched = group.tracks.some(track => track.notMatchedCount > 0)
            return (
              <div key={group.year} className="year-group">
                <button
                  type="button"
                  className={`year-group__head${open ? ' year-group__head--open' : ''}`}
                  aria-expanded={open}
                  onClick={() => toggleYear(group.year)}
                >
                  <Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} className="muted" />
                  <span className="year-group__year mono">{group.year}</span>
                  <span className="year-group__count">
                    {group.tracks.length} {plural(group.tracks.length, 'трек', 'трека', 'треков')}
                  </span>
                  {unmatched && (
                    <span title="Есть несопоставленные участки">
                      <Icon name="helpCircle" size={15} className="year-group__flag" />
                    </span>
                  )}
                </button>
                {open &&
                  group.tracks.map(track => (
                    <button
                      key={track.route.id}
                      type="button"
                      className="archive-track"
                      title="Двойной щелчок — открыть"
                      onDoubleClick={() => onOpen(track.route.id)}
                      onKeyDown={event => {
                        if (event.key === 'Enter') onOpen(track.route.id)
                      }}
                      onContextMenu={event => onTrackContextMenu(event, track)}
                    >
                      <span className="archive-track__dash" />
                      <span className="archive-track__name">{track.route.name}</span>
                      <span className="archive-track__length mono">
                        {track.lengthM !== null ? formatRouteKm(track.lengthM) : '—'}
                      </span>
                      <TrackState track={track} />
                    </button>
                  ))}
              </div>
            )
          })
        )}
      </div>
      {menu.menu !== null && <Menu {...menu.menu} onClose={menu.close} />}
    </aside>
  )
}

function FilterButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      className={`segmented__item${active ? ' segmented__item--active' : ''}`}
      aria-pressed={active}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

/** Состояние трека как в макете R1: несопоставленные участки важнее отметки «выровнен». */
function TrackState({ track }: { track: RouteSummary }) {
  if (track.notMatchedCount > 0) {
    return <span className="archive-track__state">{track.notMatchedCount} не сопост.</span>
  }
  if (track.route.alignedAt !== null) {
    return <span className="archive-track__state archive-track__state--done">выровнен</span>
  }
  return <span className="archive-track__state">не выровнен</span>
}

function filterTracks(tracks: RouteSummary[], query: string, filter: ArchiveFilter): RouteSummary[] {
  const needle = query.trim().toLowerCase()
  return tracks.filter(track => {
    if (filter === 'unmatched' && track.notMatchedCount === 0) return false
    if (filter === 'aligned' && track.route.alignedAt === null) return false
    if (needle === '') return true
    return String(track.route.year).startsWith(needle) || track.route.name.toLowerCase().includes(needle)
  })
}

/** Группы лет по убыванию года; внутри — по названию (порядок из базы). */
function groupByYear(tracks: RouteSummary[]): YearGroup[] {
  const byYear = new Map<number, RouteSummary[]>()
  for (const track of tracks) {
    const list = byYear.get(track.route.year)
    if (list) list.push(track)
    else byYear.set(track.route.year, [track])
  }
  return [...byYear.entries()].sort((a, b) => b[0] - a[0]).map(([year, list]) => ({ year, tracks: list }))
}
