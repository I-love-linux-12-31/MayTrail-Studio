import { useEffect, useMemo, useRef, useState } from 'react'
import type { ArchiveTrackSnapshot, RouteDetails, RouteSummary, SegmentDetails, VertexEdit } from '@shared/ipc'
import type { LineString, Position, SegmentState } from '@shared/model'
import { archiveEdits, editArchiveVertex, moveArchiveDraft, type ArchiveCandidate, type ArchivePair } from '@shared/archiveAlignment'
import { ArchiveMatchPanel } from './ArchiveMatchPanel'
import { ArchiveSearchPanel } from './ArchiveSearchPanel'
import { shiftedLine } from '@shared/archiveShift'
import { variantLines } from '@shared/variantPath'
import { ActionDialog } from '../../components/ActionDialog'
import { Icon, type IconName } from '../../components/Icon'
import { FitOnce, MapZoomControls } from '../../components/MapControls'
import { ArchiveSegmentPicker, TrackOverlay, TrackStateMarks } from '../../components/MapLayers'
import { Menu, useMenu } from '../../components/Menu'
import { BasemapSwitch } from '../editor/LayerPanel'
import { VertexHandles } from '../editor/VertexHandles'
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
// участки трека, ручной сдвиг и поиск пар по всему архиву.

const COMPARE_TOOLS: ToolId[] = ['select', 'move', 'split', 'snap']

const ORIGIN: Position = [0, 0]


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
  startSnap?: { segmentId: number; variantId: number | null }
  variantId: number | null
}

export function CompareScreen({ routeId, variantId, archiveId, startSnap }: CompareScreenProps) {
  const workspace = useWorkspace()
  const toasts = useToasts()
  const basemap = useBasemap()
  const menu = useMenu()
  const [details, setDetails] = useState<RouteDetails | null>(null)
  const [archive, setArchive] = useState<RouteSummary[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [trackId, setTrackId] = useState<number | null>(null)
  const [track, setTrack] = useState<ArchiveTrackSnapshot | null>(null)
  const [steps, setSteps] = useState<RouteDetails[]>([])
  const [step, setStep] = useState(0)
  const [savedDraft, setSavedDraft] = useState<RouteDetails | null>(null)
  const [proposal, setProposal] = useState<ArchiveCandidate | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [pair, setPair] = useState<ArchivePair | null>(null)
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [liveDelta, setLiveDelta] = useState<Position>(ORIGIN)
  const [saving, setSaving] = useState(false)
  const initialPick = useRef(startSnap)
  const saveLock = useRef(false)
  const [leave, setLeave] = useState<(() => void) | null>(null)
  const editing = steps[step]
  const pending = useMemo(() => editing && savedDraft ? archiveEdits(editing, savedDraft) : null, [editing, savedDraft])
  const dirty = !!pending && (pending.nodes.length > 0 || pending.segments.length > 0)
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
    setSteps([])
    setStep(0)
    setSavedDraft(null)
    setSelectedId(null)
    setSearchOpen(false)
    setTool(previous => previous === 'snap' ? 'select' : previous)
    setLiveDelta(ORIGIN)
    if (trackId === null) return
    let cancelled = false
    window.maytrail.getArchiveTrack(trackId)
      .then(snapshot => {
        if (cancelled) return
        if (initialPick.current && trackId === archiveId) {
          setMode('snap')
          setTool('snap')
          setSelectedId(initialPick.current.segmentId)
          initialPick.current = undefined
        }
        setTrack(snapshot)
        setSteps([snapshot.details])
        setSavedDraft(snapshot.details)
      })
      .catch((reason: unknown) => { if (!cancelled) toasts.show({ kind: 'error', text: describeError(reason) }) })
    return () => {
      cancelled = true
    }
  }, [trackId, archiveId, toasts])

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
    if (!editing || editing.route.id !== trackId) return null
    const { segments, variants } = editing
    const fromEditor = trackId === archiveId ? variants.find(v => v.id === startSnap?.variantId) : undefined
    const variant = fromEditor ?? variants.find(v => v.status === 'approved') ?? variants[0]
    const byId = new Map(segments.map(s => [s.id, s]))
    const visible = variant ? variant.segmentIds.map(id => byId.get(id)!) : segments
    return { visible, geometries: new Map(pending?.segments.map(s => [s.id, s.geometry])), lines: variantLines(visible, variant?.reversedSegmentIds) }
  }, [editing, trackId, pending, archiveId, startSnap])
  const selected = draft?.visible.find(s => s.id === selectedId)
  const segmentLabels = useMemo(() => kilometreLabels(draft?.visible ?? []), [draft])
  const snapDisabledReason = !selected ? 'Сначала выберите участок архивного трека'
    : saving ? 'Сохраняется трек'
    : (editing?.route.doNotSnap || selected.doNotSnap) && !(neighborEnabled && neighborYear !== null)
      ? 'Привязка к OSM отключена. Выберите соседний год.' : undefined
  useEffect(() => {
    if (tool === 'snap' && snapDisabledReason) setTool('select')
  }, [tool, snapDisabledReason])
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

  function pushStep(next: RouteDetails): void {
    setProposal(null)
    setSteps([...steps.slice(0, step + 1), next])
    setStep(step + 1)
  }
  function editPoint(id: number, edit: VertexEdit): void {
    if (!editing || saveLock.current) return
    const next = editArchiveVertex(editing, id, edit)
    if (next !== editing) pushStep(next)
  }
  function moveSelection(delta: Position): void {
    if (editing) pushStep(moveArchiveDraft(editing, [{ segmentId: selectedId, offset: delta }]))
  }
  function acceptMatch(candidate: ArchiveCandidate | null): void {
    if (!editing || !selected || saving) return
    pushStep({ ...editing, segments: editing.segments.map(s => {
      if (s.id !== selected.id) return s
      if (!candidate) return { ...s, state: 'not_matched', osmWayId: null }
      return { ...s, state: 'snapped', osmWayId: candidate.osmId, lengthM: candidate.lengthM,
        geometry: { type: 'LineString', coordinates: candidate.points } }
    }) })
  }
  /** Участок без пары помечается «не сопоставлен» (ТЗ 5.2); действующая привязка не снимается. */
  function markNotMatched(): void {
    if (selected && selected.state !== 'not_matched' && selected.state !== 'snapped') acceptMatch(null)
  }
  function openSearch(): void {
    // Предложения на карте и поиск по архиву не показываются одновременно.
    if (tool === 'snap') setTool('select')
    if (!selected) {
      if (draft?.visible.length === 1) setSelectedId(draft.visible[0].id)
      else setTool('select')
    }
    setSearchOpen(true)
  }
  async function save(): Promise<void> {
    if (!track || track.details.route.id !== trackId || !pending || !dirty || saveLock.current) return
    saveLock.current = true
    setSaving(true)
    try {
      const saved = await window.maytrail.saveArchiveEdits(trackId, track.version, pending)
      setTrack(saved)
      setSavedDraft(editing)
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
  const returnRouteId = startSnap && archiveId !== undefined ? archiveId : routeId
  const backToEditor = () => navigate(() => workspace.navigate(returnRouteId === null ? { name: 'routes' } : { name: 'editor', routeId: returnRouteId }))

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
          if (tool === 'split') toasts.notImplemented(TOOLS[tool].label)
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
        {draft && <TrackStateMarks segments={draft.visible} />}
        {tool === 'select' && draft && !saving && <>
          <ArchiveSegmentPicker segments={draft.visible} onPick={setSelectedId}
            onInsertMenu={(id, hit, x, y) => {
              setSelectedId(id)
              menu.openAt(x, y, [{ label: 'Вставить точку здесь', icon: 'circleDot',
                onSelect: () => editPoint(id, { kind: 'insert', index: hit.index, point: hit.point }) }])
            }} />
          {selected && <VertexHandles points={selected.geometry.coordinates} onEdit={edit => editPoint(selected.id, edit)}
            onMenu={(index, x, y) => menu.openAt(x, y, [{ label: 'Удалить точку', icon: 'trash', danger: true,
              shortcut: 'Del / ⌫', onSelect: () => editPoint(selected.id, { kind: 'remove', index }) }])} />}
        </>}
        {!searchOpen && mode === 'snap' && tool !== 'snap' && proposal && (
          <CandidatePreview candidate={proposal} theme={basemap.theme} />
        )}
        {searchOpen && pair && <CandidatePreview candidate={pair} theme={basemap.theme} />}
        {/* Подгоняем, когда загружен и маршрут, и выбранный трек (если он есть). */}
        <FitOnce key={trackId} lines={(routeId === null || details !== null) && archive !== null && (trackId === null || track?.details.route.id === trackId) ? fitLines : null} />

        <aside className="editor-sidebar floating">
          <div className="editor-sidebar__head">
            <IconButton icon="chevronLeft" label={returnRouteId === null ? 'К маршрутам' : 'К редактору'} onClick={backToEditor} />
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
                    setSearchOpen(false)
                    setMode('snap')
                    setTool('select')
                  }}
                >
                  <Icon name="magnet" size={14} />
                  Притягивание
                </button>
              </div>
              {mode === 'manual' && (
                <p className="side-panel__note">{tool === 'move' ? (selected ? 'Перетащите выделенный участок на карте.' : 'Перетащите весь трек или выберите участок в списке ниже.') : (selected ? 'Точки выбранного участка доступны на карте.' : 'Выберите архивный участок на карте или в списке.')}</p>
              )}
              {(mode === 'snap' || searchOpen) && <div className="range-field">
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
              {mode === 'snap' && !searchOpen && (selected && editing ? (
                <ArchiveMatchPanel key={`${trackId}/${selected.id}/${neighborEnabled}/${neighborYear}/${alignTolerance}`}
                  segment={selected} route={editing.route} year={neighborEnabled ? neighborYear : null}
                  mapPicking={tool === 'snap' && !snapDisabledReason} tolerance={alignTolerance} saving={saving} onPreview={setProposal} onAccept={candidate => {
                    acceptMatch(candidate)
                    if (candidate) setTool('select')
                  }} />
              ) : <p className="side-panel__note">Выберите участок в списке ниже.</p>)}
            </div>

            <div className="sidebar-section">
              {selected && tool === 'select' && <p className="side-panel__note">
                Перетащите точку или выделите её и нажмите Delete. Чтобы добавить точку, нажмите правой кнопкой на линию.
              </p>}
              <span className="section-label">Участки трека {trackYear ?? ''}</span>
              {track === null ? (
                <p className="muted">{trackId === null ? 'Трек не выбран.' : 'Загрузка…'}</p>
              ) : (
                <TrackSegments segments={draft?.visible ?? []} selectedId={selectedId} affected={draft?.geometries}
                  manual={mode === 'manual'} onSelect={id => {
                    setSelectedId(id)
                    if (mode === 'manual' && id === null) setTool('move')
                  }} />
              )}
            </div>
          </div>

          <div className="editor-sidebar__totals">
            <p className="side-panel__note">
              {dirty ? `Изменения ожидают сохранения. Участков: ${draft?.geometries.size ?? 0}.` : 'Изменения можно отменять до выхода из сравнения.'}
            </p>
            <div className="side-panel__actions">
              <Button icon="undo" disabled={saving || !editing || editing === steps[0]} onClick={() => pushStep(steps[0])}>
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
            snapDisabledReason={snapDisabledReason}
            onSelect={id => {
              if (id === 'snap' && snapDisabledReason) return
              if (id === 'snap') setSearchOpen(false)
              setTool(id === 'snap' && tool === 'snap' ? 'select' : id)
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
            <Button icon="search" className="floating" aria-pressed={searchOpen} disabled={!draft || saving}
              onClick={() => searchOpen ? setSearchOpen(false) : openSearch()}>
              Поиск по всему архиву
            </Button>
            <Button variant="primary" onClick={backToEditor}>
              Готово
            </Button>
          </div>
          <BasemapSwitch layer={basemap.layer} onLayer={basemap.setLayer} />
          {searchOpen && draft && trackId !== null && (
            <ArchiveSearchPanel routeId={trackId} segment={selected} tolerance={alignTolerance} saving={saving}
              title={selected ? `Участок ${trackYear} · ${segmentLabels[draft.visible.indexOf(selected)]}` : `Трек ${trackYear}`}
              onPreview={setPair} onNoPairs={markNotMatched} onClose={() => setSearchOpen(false)}
              onAccept={found => {
                acceptMatch(found)
                setSearchOpen(false)
              }} />
          )}
        </div>

        <MapZoomControls fitLines={fitLines} />
      </MapView>
      {menu.menu && <Menu {...menu.menu} onClose={menu.close} />}
      {leave && <ActionDialog title="Выйти без сохранения изменений?" submitLabel="Выйти без сохранения"
        onClose={() => setLeave(null)} onSubmit={async () => leave()}>
        <p>Несохранённые изменения трека будут потеряны.</p>
      </ActionDialog>}
    </div>
  )
}

/** Пара на карте пунктиром: эталон и то, чем станет участок. */
function CandidatePreview({ candidate, theme }: { candidate: ArchiveCandidate; theme: string }) {
  const reference = useMemo(() => [candidate.reference], [candidate])
  const result = useMemo((): LineString[] => [{ type: 'LineString', coordinates: candidate.points }], [candidate])
  return <>
    <TrackOverlay lines={reference} color="var(--line-neighbor)" dashed theme={theme} />
    <TrackOverlay lines={result} color="var(--accent)" dashed theme={theme} />
  </>
}

/** Подписи участков по километрам от старта: «Старт → 1,9 км». */
function kilometreLabels(segments: SegmentDetails[]): string[] {
  let distance = 0
  return segments.map((segment, index) => {
    const from = distance
    distance += segment.lengthM
    const fromLabel = index === 0 ? 'Старт' : formatKm(from)
    const toLabel = index === segments.length - 1 ? 'финиш' : `${formatKm(distance)} км`
    return `${fromLabel} → ${toLabel}`
  })
}

/** Участки архивного трека с километровыми отметками (макет C1). */
function TrackSegments({ segments, selectedId, affected, manual, onSelect }: {
  segments: SegmentDetails[]
  selectedId: number | null
  affected?: ReadonlyMap<number, LineString>
  manual: boolean
  onSelect: (id: number | null) => void
}) {
  const labels = kilometreLabels(segments)
  const rows = segments.map((segment, index) => ({ segment, label: labels[index] }))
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
        return <button type="button" key={segment.id} className="track-segment" aria-pressed={selectedId === segment.id}
          aria-label={`Участок ${index + 1}: ${label}`} onClick={() => onSelect(segment.id)}>{content}</button>
      })}
    </>
  )
}
