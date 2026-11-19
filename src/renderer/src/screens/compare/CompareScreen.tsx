import { useEffect, useMemo, useRef, useState } from 'react'
import type { ArchiveTrackSnapshot, RouteDetails, RouteSummary, SegmentDetails } from '@shared/ipc'
import type { LineString, Position, SegmentState } from '@shared/model'
import { archiveShiftGeometry, shiftDifference, shiftedLine, type ArchiveShift } from '@shared/archiveShift'
import { variantLines } from '@shared/variantPath'
import { ActionDialog } from '../../components/ActionDialog'
import { Icon, type IconName } from '../../components/Icon'
import { FitOnce, MapZoomControls } from '../../components/MapControls'
import { TrackOverlay } from '../../components/MapLayers'
import { MapView } from '../../components/MapView'
import { useToasts } from '../../components/Toasts'
import { Button, EmptyState, IconButton, LineSwatch } from '../../components/ui'
import { describeError, formatKm } from '../../lib/format'
import { computeVariantStats, speedsOf, variantGeometry } from '../../lib/routeStats'
import { MapToolbar, TOOLS, type ToolId } from '../editor/MapToolbar'
import { useBasemap } from '../editor/useBasemap'
import { useWorkspace } from '../workspace/WorkspaceContext'

// Сравнение с архивом (ФТ-09, ФТ-10; макеты C1 и C2): архивный трек поверх
// текущего варианта, соседний год для притягивания, допуск сопоставления,
// участки трека и ручной сдвиг.

const COMPARE_TOOLS: ToolId[] = ['select', 'move', 'split', 'snap']

const ORIGIN: Position = [0, 0]
const NO_SHIFTS: ArchiveShift[] = []

type AlignMode = 'manual' | 'snap'

const STATE_LABEL: Record<SegmentState, { text: string; icon: IconName; warn: boolean }> = {
  snapped: { text: 'сопоставлен', icon: 'link', warn: false },
  not_snapped: { text: 'без привязки', icon: 'unlink', warn: false },
  snap_outdated: { text: 'привязка устарела', icon: 'alertTriangle', warn: true },
  not_matched: { text: 'не сопоставлен', icon: 'helpCircle', warn: true }
}

interface CompareScreenProps {
  routeId: number | null
  archiveId?: number
  variantId: number | null
}

export function CompareScreen({ routeId, variantId, archiveId }: CompareScreenProps) {
  const workspace = useWorkspace()
  const toasts = useToasts()
  const basemap = useBasemap()
  const [details, setDetails] = useState<RouteDetails | null>(null)
  const [archive, setArchive] = useState<RouteSummary[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [trackId, setTrackId] = useState<number | null>(null)
  const [track, setTrack] = useState<ArchiveTrackSnapshot | null>(null)
  const [steps, setSteps] = useState<ArchiveShift[][]>([NO_SHIFTS])
  const [step, setStep] = useState(0)
  const [savedShifts, setSavedShifts] = useState(NO_SHIFTS)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [liveDelta, setLiveDelta] = useState<Position>(ORIGIN)
  const [saving, setSaving] = useState(false)
  const saveLock = useRef(false)
  const [leave, setLeave] = useState<(() => void) | null>(null)
  const shifts = steps[step]
  const pending = useMemo(() => shiftDifference(shifts, savedShifts), [shifts, savedShifts])
  const dirty = pending.length > 0
  const [neighborEnabled, setNeighborEnabled] = useState(true)
  const [neighborYear, setNeighborYear] = useState<number | null>(null)
  const [neighborLines, setNeighborLines] = useState<LineString[]>([])
  const [mode, setMode] = useState<AlignMode>('manual')
  const [tolerance, setTolerance] = useState<number | null>(null)
  const [tool, setTool] = useState<ToolId>('move')

  useEffect(() => {
    let cancelled = false
    Promise.all([routeId === null ? null : window.maytrail.getRouteDetails(routeId), window.maytrail.getRoutesOverview()])
      .then(([loaded, overview]) => {
        if (cancelled) return
        const archived = overview.filter(item => item.route.isArchive && item.route.id !== routeId)
        setDetails(loaded)
        setArchive(archived)
        setTrackId(archived.find(a => a.route.id === archiveId)?.route.id ?? archived[0]?.route.id ?? null)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setLoadError(describeError(reason))
      })
    return () => {
      cancelled = true
    }
  }, [routeId, archiveId])

  // Выбранный архивный трек: участки и линия.
  useEffect(() => {
    setTrack(null)
    setSteps([NO_SHIFTS])
    setStep(0)
    setSavedShifts(NO_SHIFTS)
    setSelectedId(null)
    setLiveDelta(ORIGIN)
    if (trackId === null) return
    let cancelled = false
    window.maytrail.getArchiveTrack(trackId)
      .then(snapshot => { if (!cancelled) setTrack(snapshot) })
      .catch((reason: unknown) => { if (!cancelled) toasts.show({ kind: 'error', text: describeError(reason) }) })
    return () => {
      cancelled = true
    }
  }, [trackId, toasts])

  const trackSummary = archive?.find(item => item.route.id === trackId)
  const neighborYears = useMemo(() => {
    const years = new Set((archive ?? []).map(item => item.route.year))
    if (trackSummary) years.delete(trackSummary.route.year)
    return [...years].sort((a, b) => b - a)
  }, [archive, trackSummary])

  // Соседний год по умолчанию — ближайший к году трека.
  useEffect(() => {
    if (trackSummary === undefined || neighborYears.length === 0) {
      setNeighborYear(null)
      return
    }
    const year = trackSummary.route.year
    setNeighborYear(current =>
      current !== null && neighborYears.includes(current)
        ? current
        : [...neighborYears].sort((a, b) => Math.abs(a - year) - Math.abs(b - year))[0]
    )
  }, [trackSummary, neighborYears])

  // Треки соседнего года — серым под выбранным треком.
  useEffect(() => {
    if (!neighborEnabled || neighborYear === null || archive === null) {
      setNeighborLines([])
      return
    }
    let cancelled = false
    const ids = archive.filter(item => item.route.year === neighborYear).map(item => item.route.id)
    Promise.all(ids.map(id => window.maytrail.getRouteTrack(id)))
      .then(tracks => {
        if (!cancelled) setNeighborLines(tracks.flatMap(item => item.lines))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [neighborEnabled, neighborYear, archive])

  const currentLine = useMemo(() => {
    if (details === null) return null
    const index = Math.max(0, details.variants.findIndex(variant => variant.id === variantId))
    const variant = details.variants[index]
    if (variant === undefined) return null
    const stats = computeVariantStats(details, variant, index, speedsOf(null))
    return { letter: stats.letter, lines: variantGeometry(stats) }
  }, [details, variantId])

  const alignTolerance = tolerance ?? workspace.settings?.alignToleranceM ?? 30
  const draft = useMemo(() => {
    if (!track || track.details.route.id !== trackId) return null
    const { segments, variants } = track.details
    const { geometries } = archiveShiftGeometry(track.details, pending)
    const all = segments.map(s => geometries.has(s.id) ? { ...s, geometry: geometries.get(s.id)! } : s)
    const variant = variants.find(v => v.status === 'approved') ?? variants[0]
    const byId = new Map(all.map(s => [s.id, s]))
    const visible = variant ? variant.segmentIds.map(id => byId.get(id)!) : all
    return { visible, geometries, lines: variantLines(visible) }
  }, [track, trackId, pending])
  const selected = mode === 'manual' ? draft?.visible.find(s => s.id === selectedId) : undefined
  const layers = useMemo(() => {
    if (!draft || !selected) return null
    const nodes = new Set([selected.startNodeId, selected.endNodeId])
    const adjacent = draft.visible.filter(s => s.id !== selected.id && (nodes.has(s.startNodeId) || nodes.has(s.endNodeId)))
    const moving = new Set([selected.id, ...adjacent.map(s => s.id)])
    return { active: [selected.geometry], adjacent, nodes, fixed: draft.visible.filter(s => !moving.has(s.id)).map(s => s.geometry) }
  }, [draft, selected])
  const adjacentLines = useMemo(() => layers?.adjacent.map(s => shiftedLine(s,
    layers.nodes.has(s.startNodeId) ? liveDelta : ORIGIN, ORIGIN, layers.nodes.has(s.endNodeId) ? liveDelta : ORIGIN
  )) ?? [], [layers, liveDelta])
  const fitLines = useMemo(() => [...(draft?.lines ?? []), ...(currentLine?.lines ?? [])], [draft, currentLine])

  function pushStep(next: ArchiveShift[]): void {
    setSteps([...steps.slice(0, step + 1), next])
    setStep(step + 1)
  }
  function moveSelection(delta: Position): void {
    const previous = shifts.find(s => s.segmentId === selectedId)?.offset ?? ORIGIN
    const offset: Position = [previous[0] + delta[0], previous[1] + delta[1]]
    const next = shifts.filter(s => s.segmentId !== selectedId)
    if (offset[0] || offset[1]) next.push({ segmentId: selectedId, offset })
    pushStep(next)
  }
  async function save(): Promise<void> {
    if (!track || track.details.route.id !== trackId || !dirty || saveLock.current) return
    saveLock.current = true
    setSaving(true)
    try {
      const saved = await window.maytrail.shiftArchiveTrack(trackId, track.version, pending)
      setTrack(saved)
      setSavedShifts(shifts)
      toasts.show({ kind: 'success', text: 'Архивный трек сохранён' })
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
    } finally {
      saveLock.current = false
      setSaving(false)
    }
  }
  function navigate(action: () => void): void {
    if (saveLock.current) return
    if (dirty) setLeave(() => action)
    else action()
  }
  const backToEditor = () => navigate(() => workspace.navigate(routeId === null ? { name: 'routes' } : { name: 'editor', routeId }))

  if (loadError !== null) {
    return (
      <div className="screen-error">
        <EmptyState icon="xCircle">Не удалось открыть сравнение: {loadError}</EmptyState>
        <Button icon="chevronLeft" onClick={backToEditor}>
          К редактору
        </Button>
      </div>
    )
  }

  const trackYear = trackSummary?.route.year
  return (
    <div className="editor-screen">
      <MapView
        layer={basemap.layer}
        onLayerUnavailable={basemap.onUnavailable}
        dimTiles={basemap.dimTiles}
        onMapClick={() => {
          if (tool === 'snap' || tool === 'split') toasts.notImplemented(TOOLS[tool].label)
        }}
      >
        <TrackOverlay lines={neighborLines} color="var(--line-neighbor)" dashed
          label={neighborYear !== null ? String(neighborYear) : undefined} labelAtEnd theme={basemap.theme} />
        {currentLine !== null && (
          <TrackOverlay lines={currentLine.lines} color="var(--line-black)" theme={basemap.theme} />
        )}
        {layers && <>
          <TrackOverlay lines={layers.fixed} color="var(--line-archive)" theme={basemap.theme} />
          <TrackOverlay lines={adjacentLines} color="var(--line-archive)" theme={basemap.theme} />
        </>}
        {draft && (
          <TrackOverlay
            lines={layers?.active ?? draft.lines}
            weight={layers ? 6 : 3}
            onShift={tool === 'move' && !saving ? moveSelection : undefined}
            onShiftPreview={layers?.adjacent.length ? setLiveDelta : undefined}
            color="var(--line-archive)"
            label={trackYear !== undefined ? String(trackYear) : undefined}
            theme={basemap.theme}
          />
        )}
        {/* Подгоняем, когда загружен и маршрут, и выбранный трек (если он есть). */}
        <FitOnce key={trackId} lines={(routeId === null || details !== null) && archive !== null && (trackId === null || track?.details.route.id === trackId) ? fitLines : null} />

        <aside className="editor-sidebar floating">
          <div className="editor-sidebar__head">
            <IconButton icon="chevronLeft" label={routeId === null ? 'К маршрутам' : 'К редактору'} onClick={backToEditor} />
            <div className="editor-sidebar__route">
              <div className="editor-sidebar__name">Сравнение с архивом</div>
              <div className="editor-sidebar__status">
                {details?.route.name ?? (routeId === null ? 'Архивные треки' : 'Загрузка…')}
                {currentLine !== null ? ` · вариант ${currentLine.letter}` : ''}
              </div>
            </div>
          </div>

          <div className="editor-sidebar__scroll">
            <div className="sidebar-section">
              <span className="section-label">Архивный трек</span>
              {archive !== null && archive.length === 0 ? (
                <EmptyState icon="archive">Архив пуст — импортируйте GPX прошлых лет на экране «Маршруты».</EmptyState>
              ) : (
                <>
                  <select
                    className="select"
                    value={trackId ?? ''}
                    aria-label="Архивный трек"
                    disabled={saving}
                    onChange={event => {
                      const id = Number(event.target.value)
                      navigate(() => setTrackId(id))
                    }}
                  >
                    {(archive ?? []).map(item => (
                      <option key={item.route.id} value={item.route.id}>
                        {item.route.year} · {item.route.name}
                      </option>
                    ))}
                  </select>
                  <div className="neighbor-row">
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={neighborEnabled}
                        disabled={neighborYears.length === 0}
                        onChange={event => setNeighborEnabled(event.target.checked)}
                      />
                      Соседний год для притягивания
                    </label>
                    <select
                      className="select neighbor-row__select"
                      value={neighborYear ?? ''}
                      disabled={!neighborEnabled || neighborYears.length === 0}
                      aria-label="Соседний год"
                      onChange={event => setNeighborYear(Number(event.target.value))}
                    >
                      {neighborYears.length === 0 && <option value="">—</option>}
                      {neighborYears.map(year => (
                        <option key={year} value={year}>
                          {year}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="line-legend">
                    {trackYear !== undefined && (
                      <span>
                        <LineSwatch color="var(--line-archive)" /> {trackYear}
                      </span>
                    )}
                    {neighborEnabled && neighborYear !== null && (
                      <span>
                        <LineSwatch color="var(--line-neighbor)" dashed /> {neighborYear}
                      </span>
                    )}
                    {currentLine !== null && (
                      <span>
                        <LineSwatch color="var(--line-black)" /> {details?.route.year} · {currentLine.letter}
                      </span>
                    )}
                  </div>
                </>
              )}
            </div>

            <div className="sidebar-section">
              <span className="section-label">Выравнивание</span>
              <div className="segmented">
                <button
                  type="button"
                  className={`segmented__item${mode === 'manual' ? ' segmented__item--active' : ''}`}
                  onClick={() => {
                    setMode('manual')
                    setTool('move')
                  }}
                >
                  <Icon name="move" size={14} />
                  Ручной сдвиг
                </button>
                <button
                  type="button"
                  className={`segmented__item${mode === 'snap' ? ' segmented__item--active' : ''}`}
                  onClick={() => {
                    setMode('snap')
                    setTool('snap')
                  }}
                >
                  <Icon name="magnet" size={14} />
                  Притягивание
                </button>
              </div>
              {mode === 'manual' ? (
                <p className="side-panel__note">{tool === 'move' ? (selected ? 'Перетащите выделенный участок на карте.' : 'Перетащите весь трек или выберите участок в списке ниже.') : 'Выберите «Ручной сдвиг», чтобы переместить трек.'}</p>
              ) : <div className="range-field">
                <div className="range-field__head">
                  <span>Допуск сопоставления</span>
                  <span className="mono">{alignTolerance} м</span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={100}
                  step={5}
                  value={alignTolerance}
                  aria-label="Допуск сопоставления"
                  onChange={event => setTolerance(Number(event.target.value))}
                />
                <div className="range-field__scale mono">
                  <span>10 м</span>
                  <span>100 м</span>
                </div>
              </div>}
            </div>

            <div className="sidebar-section">
              <span className="section-label">Участки трека {trackYear ?? ''}</span>
              {track === null ? (
                <p className="muted">{trackId === null ? 'Трек не выбран.' : 'Загрузка…'}</p>
              ) : (
                <TrackSegments segments={draft?.visible ?? []} selectedId={selectedId} affected={draft?.geometries}
                  manual={mode === 'manual'} onSelect={id => {
                    setSelectedId(id)
                    setTool('move')
                  }} />
              )}
            </div>
          </div>

          <div className="editor-sidebar__totals">
            <p className="side-panel__note">
              {dirty ? `Сдвиг ожидает сохранения. Участков: ${draft?.geometries.size ?? 0}.` : 'Сдвиги можно отменять до выхода из сравнения.'}
            </p>
            <div className="side-panel__actions">
              <Button icon="undo" disabled={saving || !shifts.length} onClick={() => pushStep(NO_SHIFTS)}>
                Отменить всё
              </Button>
              <Button variant="primary" icon="check" disabled={saving || !dirty} onClick={() => void save()}>
                Сохранить трек
              </Button>
            </div>
          </div>
        </aside>

        <div className="map-top-center">
          <MapToolbar
            tools={COMPARE_TOOLS}
            active={tool}
            onSelect={id => {
              setTool(id)
              if (id === 'move' || id === 'snap') setMode(id === 'move' ? 'manual' : 'snap')
            }}
            onUndo={() => setStep(step - 1)}
            onRedo={() => setStep(step + 1)}
            canUndo={!saving && step > 0}
            canRedo={!saving && step + 1 < steps.length}
          />
        </div>

        <div className="map-top-right">
          <div className="map-actions">
            <Button icon="search" className="floating" onClick={() => toasts.notImplemented('Поиск по всему архиву')}>
              Поиск по всему архиву
            </Button>
            <Button variant="primary" onClick={backToEditor}>
              Готово
            </Button>
          </div>
        </div>

        <MapZoomControls fitLines={fitLines} />
      </MapView>
      {leave && <ActionDialog title="Выйти без сохранения сдвига?" submitLabel="Выйти без сохранения"
        onClose={() => setLeave(null)} onSubmit={async () => leave()}>
        <p>Несохранённые изменения положения трека будут потеряны.</p>
      </ActionDialog>}
    </div>
  )
}

/** Участки архивного трека с километровыми отметками (макет C1). */
function TrackSegments({ segments, selectedId, affected, manual, onSelect }: {
  segments: SegmentDetails[]
  selectedId: number | null
  affected?: ReadonlyMap<number, LineString>
  manual: boolean
  onSelect: (id: number | null) => void
}) {
  let distance = 0
  const rows = segments.map((segment, index) => {
    const from = distance
    distance += segment.lengthM
    const fromLabel = index === 0 ? 'Старт' : formatKm(from)
    const toLabel = index === segments.length - 1 ? 'финиш' : `${formatKm(distance)} км`
    return { segment, label: `${fromLabel} → ${toLabel}` }
  })
  if (rows.length === 0) return <p className="muted">В треке нет участков.</p>
  return (
    <>
      {manual && <button type="button" className="track-segment" aria-pressed={selectedId === null}
        onClick={() => onSelect(null)}><Icon name="move" size={14} />Весь трек</button>}
      {rows.map(({ segment, label }, index) => {
        const state = STATE_LABEL[segment.state]
        const content = <>
          <Icon name={state.icon} size={14} className={state.warn ? 'text-warn' : 'muted'} />
          <span className="track-segment__label">{label}</span>
          <span className="track-segment__state">{affected?.has(segment.id) ? 'изменён' : state.text}</span>
        </>
        return manual ? <button type="button" key={segment.id} className="track-segment" aria-pressed={selectedId === segment.id}
          aria-label={`Участок ${index + 1}: ${label}`} onClick={() => onSelect(segment.id)}>{content}</button>
          : <div key={segment.id} className="track-segment">{content}</div>
      })}
    </>
  )
}
