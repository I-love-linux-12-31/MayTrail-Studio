import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ArchiveTrackSnapshot, CompareSplitRequest, RouteDetails, RouteSummary, SegmentDetails, VariantDetails, VertexEdit } from '@shared/ipc'
import type { LineString, Position, SegmentState } from '@shared/model'
import {
  archiveEdits, editArchiveVertex, moveArchiveDraft, moveRouteDraft, replacedLine, type ArchiveCandidate, type ArchivePair
} from '@shared/archiveAlignment'
import { ArchiveMatchPanel, type MatchSource } from './ArchiveMatchPanel'
import { ArchiveSearchPanel } from './ArchiveSearchPanel'
import { shiftedLine } from '@shared/archiveShift'
import { variantLetter } from '@shared/exportNames'
import { variantLines } from '@shared/variantPath'
import { ActionDialog } from '../../components/ActionDialog'
import { Icon, type IconName } from '../../components/Icon'
import { FitOnce, MapZoomControls } from '../../components/MapControls'
import { ArchiveSegmentPicker, TrackOverlay, TrackStateMarks, type LineHit } from '../../components/MapLayers'
import { Menu, useMenu } from '../../components/Menu'
import { BasemapSwitch } from '../editor/LayerPanel'
import { VertexHandles } from '../editor/VertexHandles'
import { MapView } from '../../components/MapView'
import { useToasts } from '../../components/Toasts'
import { Button, EmptyState, IconButton, LineSwatch } from '../../components/ui'
import { describeError, formatKm } from '../../lib/format'
import { computeVariantStats, speedsOf, variantGeometry } from '@shared/routeStats'
import { MapToolbar, type ToolId } from '../editor/MapToolbar'
import { useBasemap } from '../editor/useBasemap'
import { useWorkspace } from '../workspace/WorkspaceContext'

// Сравнение с архивом (ФТ-09, ФТ-10; макеты C1 и C2): архивный трек поверх
// текущего варианта, соседний год для притягивания, допуск сопоставления,
// участки трека, ручной сдвиг и поиск пар по всему архиву. Правится один из двух
// маршрутов — архивный трек или текущий; второй не меняется и служит ориентиром.

// «Разделить» (split) скрыт по решению команды: разделение записывается сразу и
// не отменяется. Обработка щелчка и окно согласия ниже оставлены — чтобы вернуть
// инструмент, достаточно добавить 'split' в этот список.
const COMPARE_TOOLS: ToolId[] = ['select', 'move', 'snap']

const ORIGIN: Position = [0, 0]

type AlignMode = 'manual' | 'snap'
/** Какой маршрут правится: архивный трек или текущий (вариант из редактора). */
type EditTarget = 'archive' | 'current'
/** Где разделить участок; версия и согласие добавляются при записи. */
type SplitTarget = Omit<CompareSplitRequest, 'version' | 'confirmedVariantId'>

/** Участки показанного варианта и его линии; без вариантов — все участки. */
function shownLines(details: RouteDetails, variant: VariantDetails | undefined) {
  const byId = new Map(details.segments.map(s => [s.id, s]))
  const visible = variant ? variant.segmentIds.map(id => byId.get(id)!) : details.segments
  return { visible, lines: variantLines(visible, variant?.reversedSegmentIds) }
}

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
  const [leave, setLeave] = useState<{ action: () => void; switching: boolean } | null>(null)
  const [target, setTarget] = useState<EditTarget>('archive')
  const targetRef = useRef<EditTarget>('archive')
  const switchRun = useRef(0)
  /** Текущий маршрут, когда правится он: версия нужна для сохранения. */
  const [routeSnapshot, setRouteSnapshot] = useState<ArchiveTrackSnapshot | null>(null)
  /** Буква утверждённого варианта, ждущего согласия на перевод в черновик. */
  const [confirmSave, setConfirmSave] = useState<string | null>(null)
  /** Разделение, ждущее согласия: сохранить черновик и (или) перевести утверждённый вариант в черновик. */
  const [splitAsk, setSplitAsk] = useState<{ split: SplitTarget; save: boolean; approvedLetter: string | null } | null>(null)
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

  /** Начинает черновик заново: история правок, выделение и поиск — от этого снимка. */
  const loadDraft = useCallback((snapshot: RouteDetails | null) => {
    setSteps(snapshot ? [snapshot] : [])
    setStep(0)
    setSavedDraft(snapshot)
    setSelectedId(null)
    setSearchOpen(false)
    setTool(previous => previous === 'snap' ? 'select' : previous)
    setLiveDelta(ORIGIN)
  }, [])

  // Выбранный архивный трек: участки и линия. Если правится текущий маршрут,
  // трек — только ориентир, и его смена черновик не трогает.
  useEffect(() => {
    setTrack(null)
    if (targetRef.current === 'archive') loadDraft(null)
    if (trackId === null) return
    let cancelled = false
    window.maytrail.getArchiveTrack(trackId)
      .then(snapshot => {
        if (cancelled) return
        setTrack(snapshot)
        if (targetRef.current !== 'archive') return
        loadDraft(snapshot.details)
        if (initialPick.current && trackId === archiveId) {
          setMode('snap')
          setTool('snap')
          setSelectedId(initialPick.current.segmentId)
          initialPick.current = undefined
        }
      })
      .catch((reason: unknown) => { if (!cancelled) toasts.show({ kind: 'error', text: describeError(reason) }) })
    return () => {
      cancelled = true
    }
  }, [trackId, archiveId, toasts, loadDraft])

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
    return { letter: stats.letter, variantId: variant.id, lines: variantGeometry(stats) }
  }, [details, variantId])

  /** Почему текущий маршрут нельзя править здесь; undefined — можно. */
  const currentLock = useMemo(() => {
    if (!details) return 'Маршрут загружается'
    if (!currentLine) return 'В маршруте нет вариантов'
    if (details.route.isArchive) return undefined
    const variant = details.variants.find(v => v.id === currentLine.variantId)!
    if (variant.status === 'archived') return 'Вариант в архиве — доступен только для просмотра'
    const shared = details.variants.some(v => v.status === 'archived' && v.segmentIds.some(id => variant.segmentIds.includes(id)))
    return shared ? 'Участки варианта входят в архивный вариант' : undefined
  }, [details, currentLine])

  // Вариант архивного трека: из редактора, если сравнение открыто оттуда, иначе утверждённый.
  const archiveVariant = useCallback((track: RouteDetails) =>
    (track.route.id === archiveId ? track.variants.find(v => v.id === startSnap?.variantId) : undefined) ??
      track.variants.find(v => v.status === 'approved') ?? track.variants[0], [archiveId, startSnap])

  const alignTolerance = tolerance ?? workspace.settings?.alignToleranceM ?? 30
  const editedId = target === 'archive' ? trackId : routeId
  const draft = useMemo(() => {
    if (!editing || editing.route.id !== editedId) return null
    const variant = target === 'archive' ? archiveVariant(editing)
      : editing.variants.find(v => v.id === variantId) ?? editing.variants[0]
    return { ...shownLines(editing, variant), geometries: new Map(pending?.segments.map(s => [s.id, s.geometry])) }
  }, [editing, editedId, target, pending, archiveVariant, variantId])
  // Ориентир, когда правится текущий маршрут, — показанный вариант архивного трека.
  const archiveReference = useMemo(() => {
    if (target !== 'current' || !track || track.details.route.id !== trackId) return null
    const variant = archiveVariant(track.details)
    return { variantId: variant?.id ?? null, lines: shownLines(track.details, variant).lines }
  }, [target, track, trackId, archiveVariant])
  const selected = draft?.visible.find(s => s.id === selectedId)
  const segmentLabels = useMemo(() => kilometreLabels(draft?.visible ?? []), [draft])
  /** С чем сопоставить выбранный участок; ориентир — второй маршрут сравнения. */
  const matchSources = useMemo((): MatchSource[] => {
    if (!editing || !selected) return []
    const year: MatchSource[] = neighborEnabled && neighborYear !== null
      ? [{ key: 'year', label: `Маршруты ${neighborYear} года`, year: neighborYear }] : []
    // Привязка рабочего маршрута к тропам меняет и покрытие — она остаётся в редакторе.
    const osm: MatchSource[] = !editing.route.isArchive || editing.route.doNotSnap || selected.doNotSnap ? []
      : [{ key: 'osm', label: 'Тропы OpenStreetMap', year: null }]
    if (target === 'current') {
      const reference: MatchSource[] = archiveReference && trackId !== null ? [{ key: 'reference', label: `Архивный трек ${track?.details.route.year}`,
        year: null, reference: { routeId: trackId, variantId: archiveReference.variantId } }] : []
      return [...reference, ...year, ...osm]
    }
    const reference: MatchSource[] = currentLine && routeId !== null ? [{ key: 'reference', label: `Текущий маршрут · вариант ${currentLine.letter}`,
      year: null, reference: { routeId, variantId: currentLine.variantId } }] : []
    return [...year, ...reference, ...osm]
  }, [editing, selected, neighborEnabled, neighborYear, target, archiveReference, trackId, track, currentLine, routeId])
  const snapDisabledReason = !selected ? `Сначала выберите участок ${target === 'archive' ? 'архивного трека' : 'маршрута'}`
    : saving ? 'Идёт сохранение'
    : matchSources.length === 0 ? 'Привязка к OSM отключена. Выберите соседний год.' : undefined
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
  const referenceLines = target === 'archive' ? currentLine?.lines : archiveReference?.lines
  const fitLines = useMemo(() => [...(draft?.lines ?? []), ...(referenceLines ?? [])], [draft, referenceLines])
  const editColor = target === 'archive' ? 'var(--line-archive)' : 'var(--line-black)'
  /** Что правится — в подсказках: «трек» или «маршрут». */
  const whole = target === 'archive' ? 'трек' : 'маршрут'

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
    if (!editing) return
    // Рабочий маршрут сдвигается как в редакторе: привязка к тропе устаревает.
    const move = editing.route.isArchive ? moveArchiveDraft : moveRouteDraft
    pushStep(move(editing, [{ segmentId: selectedId, offset: delta }]))
  }
  function acceptMatch(candidate: ArchiveCandidate | null): void {
    if (!editing || !selected || saving) return
    // «Не сопоставлен» бывает только у архивного трека (ТЗ 5.2).
    if (!candidate && !editing.route.isArchive) return
    pushStep({ ...editing, segments: editing.segments.map(s => {
      if (s.id !== selected.id) return s
      if (!candidate) return { ...s, state: 'not_matched', osmWayId: null }
      const geometry: LineString = { type: 'LineString', coordinates: candidate.points }
      if (!editing.route.isArchive) return replacedLine(s, geometry)
      return { ...s, state: 'snapped', osmWayId: candidate.osmId, lengthM: candidate.lengthM, geometry }
    }) })
  }
  /** Участок без пары помечается «не сопоставлен» (ТЗ 5.2); действующая привязка не снимается. */
  function markNotMatched(): void {
    if (editing?.route.isArchive && selected && selected.state !== 'not_matched' && selected.state !== 'snapped') acceptMatch(null)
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
  /** Снимок правящегося маршрута, если он совпадает с черновиком. */
  function editedSnapshot(): ArchiveTrackSnapshot | null {
    const snapshot = target === 'archive' ? track : routeSnapshot
    return snapshot && snapshot.details.route.id === editedId ? snapshot : null
  }
  /** Индекс утверждённого варианта рабочего маршрута, который задевают участки; −1 — не задевают. */
  function approvedTouched(snapshot: ArchiveTrackSnapshot, segmentIds: ReadonlySet<number>): number {
    const { route, variants } = snapshot.details
    return route.isArchive ? -1 : variants.findIndex(v => v.status === 'approved' && v.segmentIds.some(id => segmentIds.has(id)))
  }
  async function save(confirmed = false): Promise<void> {
    const snapshot = editedSnapshot()
    if (!snapshot || !editing || !pending || !dirty || saveLock.current) return
    const approvedIndex = approvedTouched(snapshot, new Set(pending.segments.map(s => s.id)))
    // Как в редакторе: утверждённый вариант уходит в черновик только с согласия.
    if (approvedIndex >= 0 && !confirmed) {
      setConfirmSave(variantLetter(approvedIndex))
      return
    }
    await persist(snapshot, snapshot.details.variants[approvedIndex]?.id)
  }
  /** Записывает черновик; возвращает новый снимок или null, если запись не удалась. */
  async function persist(snapshot: ArchiveTrackSnapshot, confirmedVariantId?: number): Promise<ArchiveTrackSnapshot | null> {
    if (!editing || !pending || saveLock.current) return null
    const { route } = snapshot.details
    saveLock.current = true
    setSaving(true)
    try {
      const saved = route.isArchive
        ? await window.maytrail.saveArchiveEdits(route.id, snapshot.version, pending)
        : await window.maytrail.saveCompareRoute(route.id, snapshot.version, pending, confirmedVariantId)
      if (target === 'archive') {
        setTrack(saved)
        setSavedDraft(editing)
      } else {
        setRouteSnapshot(saved)
        setDetails(saved.details)
        // Статус утверждённого варианта мог смениться — шаги черновика его не хранят.
        const fresh = saved.details.variants
        setSteps(all => all.map(s => ({ ...s, variants: fresh })))
        setSavedDraft({ ...editing, variants: fresh })
      }
      toasts.show({ kind: 'success', text: target === 'archive' ? 'Архивный трек сохранён' : 'Маршрут сохранён' })
      return saved
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
      return null
    } finally {
      saveLock.current = false
      setSaving(false)
    }
  }
  /** Щелчок инструментом «Разделить»: при несохранённых правках или утверждённом варианте — сначала согласие. */
  function requestSplit(segmentId: number, hit: LineHit): void {
    const snapshot = editedSnapshot()
    const segment = editing?.segments.find(s => s.id === segmentId)
    if (!snapshot || !segment || saveLock.current) return
    const split: SplitTarget = { segmentId, expected: segment.geometry.coordinates, index: hit.index, point: hit.splitPoint }
    const touched = new Set([segmentId, ...(dirty && pending ? pending.segments.map(s => s.id) : [])])
    const approvedIndex = approvedTouched(snapshot, touched)
    if (dirty || approvedIndex >= 0) {
      setSplitAsk({ split, save: dirty, approvedLetter: approvedIndex >= 0 ? variantLetter(approvedIndex) : null })
    } else {
      void runSplit(split)
    }
  }
  /** Сохраняет черновик (если есть правки) и делит участок; линия не меняется, появляется узел. */
  async function runSplit(split: SplitTarget): Promise<void> {
    let snapshot = editedSnapshot()
    if (!snapshot || saveLock.current) return
    if (dirty) {
      const approvedIndex = approvedTouched(snapshot, new Set(pending?.segments.map(s => s.id)))
      snapshot = await persist(snapshot, snapshot.details.variants[approvedIndex]?.id)
      if (!snapshot) return
    }
    const { route, variants } = snapshot.details
    const approved = route.isArchive ? undefined : variants.find(v => v.status === 'approved' && v.segmentIds.includes(split.segmentId))
    saveLock.current = true
    setSaving(true)
    try {
      const saved = await window.maytrail.splitCompareSegment(route.id, { ...split, version: snapshot.version, confirmedVariantId: approved?.id })
      if (target === 'archive') {
        setTrack(saved)
      } else {
        setRouteSnapshot(saved)
        setDetails(saved.details)
      }
      loadDraft(saved.details)
      setSelectedId(split.segmentId)
      toasts.show({ kind: 'success', text: 'Участок разделён' })
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
    } finally {
      saveLock.current = false
      setSaving(false)
    }
  }
  function navigate(action: () => void, switching = false): void {
    if (saveLock.current) return
    if (dirty) setLeave({ action, switching })
    else action()
  }
  /** Переключает правку между архивным треком и текущим маршрутом; второй становится ориентиром. */
  function chooseTarget(next: EditTarget): void {
    if (next === target || routeId === null) return
    navigate(() => {
      const run = ++switchRun.current
      targetRef.current = next
      setTarget(next)
      setProposal(null)
      setPair(null)
      if (next === 'archive') {
        loadDraft(track?.details.route.id === trackId ? track.details : null)
        return
      }
      loadDraft(null)
      setRouteSnapshot(null)
      const archived = details?.route.isArchive
      void (archived ? window.maytrail.getArchiveTrack(routeId) : window.maytrail.getCompareRoute(routeId))
        .then(snapshot => {
          if (switchRun.current !== run) return
          setRouteSnapshot(snapshot)
          setDetails(snapshot.details)
          loadDraft(snapshot.details)
        }, (reason: unknown) => {
          if (switchRun.current !== run) return
          toasts.show({ kind: 'error', text: describeError(reason) })
          targetRef.current = 'archive'
          setTarget('archive')
          loadDraft(track?.details.route.id === trackId ? track.details : null)
        })
    }, true)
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
        layerRevision={basemap.layerRevision}
        onLayerUnavailable={basemap.onUnavailable}
        dimTiles={basemap.dimTiles}
      >
        <TrackOverlay lines={neighborLines} color="var(--line-neighbor)" dashed
          label={neighborYear !== null ? String(neighborYear) : undefined} labelAtEnd theme={basemap.theme} />
        {/* Ориентир — второй маршрут сравнения; цвет у каждого маршрута свой, что бы ни правилось. */}
        {target === 'archive' && currentLine !== null && (
          <TrackOverlay lines={currentLine.lines} color="var(--line-black)" theme={basemap.theme} />
        )}
        {archiveReference && (
          <TrackOverlay lines={archiveReference.lines} color="var(--line-archive)" theme={basemap.theme}
            label={trackYear !== undefined ? String(trackYear) : undefined} />
        )}
        {layers && <>
          <TrackOverlay lines={layers.fixed} color={editColor} theme={basemap.theme} />
          <TrackOverlay lines={adjacentLines} color={editColor} theme={basemap.theme} />
        </>}
        {draft && (
          <TrackOverlay
            lines={layers?.active ?? draft.lines}
            weight={layers ? 6 : 3}
            onShift={tool === 'move' && !saving ? moveSelection : undefined}
            onShiftPreview={layers?.adjacent.length ? setLiveDelta : undefined}
            color={editColor}
            label={target === 'archive' && trackYear !== undefined ? String(trackYear) : undefined}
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
        {tool === 'split' && draft && !saving && <ArchiveSegmentPicker segments={draft.visible} onPick={requestSplit} />}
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
            {routeId !== null && <div className="sidebar-section">
              <span className="section-label">Что править</span>
              <div className="segmented" role="radiogroup" aria-label="Что править">
                <button type="button" role="radio" aria-checked={target === 'archive'} disabled={saving}
                  className={`segmented__item${target === 'archive' ? ' segmented__item--active' : ''}`}
                  onClick={() => chooseTarget('archive')}>
                  Архивный трек
                </button>
                <button type="button" role="radio" aria-checked={target === 'current'} disabled={saving || !!currentLock || trackId === null}
                  title={currentLock} className={`segmented__item${target === 'current' ? ' segmented__item--active' : ''}`}
                  onClick={() => chooseTarget('current')}>
                  Текущий маршрут
                </button>
              </div>
              <p className="side-panel__note">
                {target === 'archive'
                  ? currentLine !== null && `Маршрут ${details?.route.year} · ${currentLine.letter} не меняется и служит ориентиром.`
                  : trackYear !== undefined && `Трек ${trackYear} не меняется и служит ориентиром.`}
                {target === 'archive' && currentLock && currentLine !== null && ` ${currentLock}.`}
              </p>
            </div>}

            <div className="sidebar-section">
              <span className="section-label">{target === 'archive' ? 'Архивный трек' : 'Ориентир — архивный трек'}</span>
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
                      // Смена ориентира не трогает черновик текущего маршрута.
                      if (target === 'current') setTrackId(id)
                      else navigate(() => setTrackId(id))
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
              {mode === 'manual' && tool !== 'split' && (
                <p className="side-panel__note">{tool === 'move' ? (selected ? 'Перетащите выделенный участок на карте.' : `Перетащите весь ${whole} или выберите участок в списке ниже.`) : (selected ? 'Точки выбранного участка доступны на карте.' : 'Выберите участок на карте или в списке.')}</p>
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
                <ArchiveMatchPanel key={`${target}/${trackId}/${selected.id}/${neighborEnabled}/${neighborYear}/${alignTolerance}`}
                  segment={selected} routeId={editing.route.id} sources={matchSources}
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
              {tool === 'split' && <p className="side-panel__note">
                Щёлкните по линии там, где участок нужно разделить, — части можно будет сдвигать отдельно. Линия не меняется, разделение записывается сразу.
              </p>}
              <span className="section-label">
                {target === 'archive' ? `Участки трека ${trackYear ?? ''}` : `Участки варианта ${currentLine?.letter ?? ''}`}
              </span>
              {target === 'archive' && track === null ? (
                <p className="muted">{trackId === null ? 'Трек не выбран.' : 'Загрузка…'}</p>
              ) : target === 'current' && !draft ? (
                <p className="muted">Загрузка…</p>
              ) : (
                <TrackSegments segments={draft?.visible ?? []} selectedId={selectedId} affected={draft?.geometries}
                  whole={whole} manual={mode === 'manual'} onSelect={id => {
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
              {/* «Сохранить маршрут» не помещается рядом с «Отменить всё»; что правится, видно выше. */}
              <Button variant="primary" icon="check" disabled={saving || !dirty} title={`Сохранить ${whole}`} onClick={() => void save()}>
                {target === 'archive' ? 'Сохранить трек' : 'Сохранить'}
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
          {searchOpen && draft && editedId !== null && (
            <ArchiveSearchPanel routeId={editedId} segment={selected} tolerance={alignTolerance} saving={saving}
              marksUnmatched={!!editing?.route.isArchive}
              title={target === 'archive'
                ? (selected ? `Участок ${trackYear} · ${segmentLabels[draft.visible.indexOf(selected)]}` : `Трек ${trackYear}`)
                : `${selected ? 'Участок' : 'Маршрут'} · вариант ${currentLine?.letter ?? ''}${selected ? ` · ${segmentLabels[draft.visible.indexOf(selected)]}` : ''}`}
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
      {leave && <ActionDialog title={leave.switching ? 'Переключиться без сохранения?' : 'Выйти без сохранения изменений?'}
        submitLabel={leave.switching ? 'Не сохранять' : 'Выйти без сохранения'}
        onClose={() => setLeave(null)} onSubmit={async () => leave.action()}>
        <p>Несохранённые изменения {target === 'archive' ? 'трека' : 'маршрута'} будут потеряны.</p>
      </ActionDialog>}
      {confirmSave !== null && <ActionDialog title="Сохранить маршрут?" submitLabel="Сохранить маршрут"
        onClose={() => setConfirmSave(null)} onSubmit={() => save(true)}>
        <p>После сохранения вариант {confirmSave} перейдёт из утверждённого в черновик.</p>
      </ActionDialog>}
      {splitAsk !== null && <ActionDialog title="Разделить участок?" submitLabel={splitAsk.save ? 'Сохранить и разделить' : 'Разделить'}
        focusSubmit onClose={() => setSplitAsk(null)} onSubmit={() => runSplit(splitAsk.split)}>
        {splitAsk.save && <p>Разделение записывается сразу, поэтому несохранённые изменения {target === 'archive' ? 'трека' : 'маршрута'} будут сохранены.</p>}
        {splitAsk.approvedLetter !== null && <p>Вариант {splitAsk.approvedLetter} перейдёт из утверждённого в черновик.</p>}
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
function TrackSegments({ segments, selectedId, affected, whole, manual, onSelect }: {
  segments: SegmentDetails[]
  selectedId: number | null
  affected?: ReadonlyMap<number, LineString>
  /** «трек» или «маршрут». */
  whole: string
  manual: boolean
  onSelect: (id: number | null) => void
}) {
  const labels = kilometreLabels(segments)
  const rows = segments.map((segment, index) => ({ segment, label: labels[index] }))
  if (rows.length === 0) return <p className="muted">{whole === 'трек' ? 'В треке нет участков.' : 'В варианте нет участков.'}</p>
  return (
    <>
      {manual && <button type="button" className="track-segment" aria-pressed={selectedId === null}
        onClick={() => onSelect(null)}><Icon name="move" size={14} />Весь {whole}</button>}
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
