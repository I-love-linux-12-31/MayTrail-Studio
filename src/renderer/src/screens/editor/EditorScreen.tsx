import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { snapCandidateMetrics, type District, type SnapCandidate } from '@shared/osm'
import { useSnapSearch } from './useSnapSearch'
import { archiveShiftGeometry } from '@shared/archiveShift'
import { nodeConnections, snappedNodeIds } from '@shared/variantPath'
import type { LineString as LineGeometry, Position, TileLayer } from '@shared/model'
import type { EditorDetails, RouteSummary, SegmentEdit } from '@shared/ipc'
import { Icon } from '../../components/Icon'
import { FitOnce, MapZoomControls } from '../../components/MapControls'
import { RouteLayers, TrackOverlay, type LineHit, type VariantLayer } from '../../components/MapLayers'
import { MapView } from '../../components/MapView'
import { Menu, useMenu, type MenuEntry } from '../../components/Menu'
import { useToasts } from '../../components/Toasts'
import { Button, EmptyState, IconButton, Modal, Toggle } from '../../components/ui'
import { describeError, formatDuration, formatKm } from '../../lib/format'
import { SURFACE_TITLE, computeVariantStats, speedsOf, type SegmentStats } from '@shared/routeStats'
import { LINE_COLORS, defaultLineColor, lineColorCss, type LineColorId } from '../../lib/mapColors'
import { useOnline } from '../../lib/useOnline'
import { useRouteExport } from '../routes/useRouteExport'
import { AreaPrefetchForm } from '../settings/AreaPrefetchForm'
import { useWorkspace } from '../workspace/WorkspaceContext'
import { CompareVariantsDialog } from './CompareVariantsDialog'
import { ApproveVariantDialog } from './ApproveVariantDialog'
import { VertexHandles } from './VertexHandles'
import { RenameRouteDialog } from '../../components/RenameRouteDialog'
import { ActionDialog } from '../../components/ActionDialog'
import { SnapTargets } from './SnapTargets'
import { OsmRoadLayer } from './OsmRoadLayer'
import { DeleteNodePreview, type DeleteTarget } from './DeleteNodePreview'
import { MoveNodeDialog, type NodeMove } from './MoveNodeDialog'
import { LineDrawing, type BranchStart } from './LineDrawing'
import { EditorSidebar } from './EditorSidebar'
import { ExportDialog } from './ExportDialog'
import { BasemapSwitch, LayerPanel } from './LayerPanel'
import { MapToolbar, TOOLS, type ToolId } from './MapToolbar'
import { SegmentPanel } from './SegmentPanel'
import { StatsPanel, type StatsTab } from './StatsPanel'
import { useBasemap } from './useBasemap'
import { SurfaceDialog } from './SurfaceDialog'
import { hadSnap, SURFACES, type Surface } from '@shared/model'

// Редактор маршрута (ФТ-01–ФТ-08; макеты E1–E11, X1). Каркас: карта с
// вариантами и узлами, панели вариантов, участков, статистики и слоёв
// работают на данных из базы. Правки линии и действия истории сохраняются при завершении.

type MoveTarget = { nodeId: number; variantId: number; label: string }

const EDITOR_TOOLS: ToolId[] = ['select', 'line', 'point', 'node', 'split', 'snap', 'move']
/** Архивный трек в редакторе не делится: «Разделить участок» скрыт. */
const ARCHIVE_EDITOR_TOOLS = EDITOR_TOOLS.filter(id => id !== 'split')

const NO_SEGMENTS: ReadonlySet<number> = new Set()

type RightPanel = { kind: 'segment' } | { kind: 'wholeVariant'; variantId: number } | { kind: 'stats'; tab: StatsTab; differences?: boolean; comparisonIds?: number[] } | null

type Dialog = { kind: 'variant'; action: 'rename' | 'archive' | 'delete'; id: number; title: string }
  | { kind: 'renameRoute' }
  | { kind: 'compare'; initialIds: number[] }
  | { kind: 'surface'; segment: SegmentStats; variantId: number; whole?: Surface; approved?: VariantLayer }
  | { kind: 'confirmEdit'; title: string; letter: string; save: () => Promise<EditorDetails> }
  | { kind: 'deleteNode'; target: DeleteTarget }
  | { kind: 'move'; move: NodeMove }
  | { kind: 'resnap'; ids: number[] }
  | { kind: 'prefetch'; area: District }
  | { kind: 'export'; variantIds?: number[] } | { kind: 'approve'; variantId: number } | null

const EDIT_TITLE: Record<SegmentEdit['kind'], string> = {
  insert: 'Вставить точку', move: 'Переместить точку', remove: 'Удалить точку', shift: 'Сдвинуть участок',
  split: 'Разделить участок', applySnap: 'Привязать участок', deleteSegment: 'Удалить участок',
  resetOsmSurface: 'Восстановить покрытие OSM', doNotSnap: 'Изменить режим привязки', surface: 'Изменить покрытие'
}

const snapLine = (candidate: SnapCandidate) => candidate.wayGeometry

export function EditorScreen({ routeId }: { routeId: number }) {
  const workspace = useWorkspace()
  const toasts = useToasts()
  const exportRoute = useRouteExport()
  const online = useOnline()
  const basemap = useBasemap()
  const menu = useMenu()

  const [details, setDetails] = useState<EditorDetails | null>(null)
  const [focusGeometry, setFocusGeometry] = useState<LineGeometry | null>(null)
  const currentEdit = useRef(details?.history.undo)
  currentEdit.current = details?.history.undo
  const [loadError, setLoadError] = useState<string | null>(null)
  const [archive, setArchive] = useState<RouteSummary[]>([])
  const [activeVariantId, setActiveVariantId] = useState<number | null>(null)
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set())
  const [colors, setColors] = useState<ReadonlyMap<number, LineColorId>>(new Map())
  const [selectedSegmentId, setSelectedSegmentId] = useState<number | null>(null)
  const [rightPanel, setRightPanel] = useState<RightPanel>(null)
  const { snap, clearSnap, searchSnap, chooseSnap } = useSnapSearch(routeId)
  const [layersOpen, setLayersOpen] = useState(false)
  const [tool, setTool] = useState<ToolId>('select')
  const [moveTarget, setMoveTarget] = useState<MoveTarget | null>(null)
  const explicitMove = tool === 'move' && moveTarget?.variantId === activeVariantId ? moveTarget : null
  const [newVariantOnly, setNewVariantOnly] = useState(false)
  const [branchStart, setBranchStart] = useState<BranchStart | null>(null)
  const [magneticLine, setMagneticLine] = useState(false)
  const [drawStatus, setDrawStatus] = useState('')
  const [regionLoading, setRegionLoading] = useState(false)
  const [savingLine, setSavingLine] = useState(false)
  const editing = useRef(false)
  const [editPending, setEditPending] = useState(false)
  const satellite = basemap.layer !== 'osm'
  const [roadVisibility, setRoadVisibility] = useState({ osm: false, satellite: true })
  const roadView = satellite ? 'satellite' : 'osm'
  const showRoads = roadVisibility[roadView]
  const [brightness, setBrightness] = useState(1)
  const [showSegmentLabels, setShowSegmentLabels] = useState(false)
  const [showHiddenDashed, setShowHiddenDashed] = useState(true)
  const [archiveTrack, setArchiveTrack] = useState<{ id: number; lines: LineGeometry[] } | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)

  useEffect(() => {
    let cancelled = false
    window.maytrail
      .openRouteEditor(routeId)
      .then(loaded => {
        if (cancelled) return
        setDetails(loaded)
        const approved = loaded.variants.find(variant => variant.status === 'approved')
        setActiveVariantId((approved ?? loaded.variants[0])?.id ?? null)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setLoadError(describeError(reason))
      })
    window.maytrail
      .getRoutesOverview()
      .then(list => {
        if (!cancelled) setArchive(list.filter(item => item.route.isArchive && item.route.id !== routeId))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [routeId])

  const magnetic = magneticLine && !details?.route.doNotSnap
  useEffect(() => {
    if (!magnetic || tool !== 'line') return
    let active = true
    const refresh = () => void window.maytrail.osmStatus().then(s => {
      if (active) setRegionLoading(s.running)
    }).catch(() => { if (active) setRegionLoading(false) })
    refresh()
    const timer = window.setInterval(refresh, 1000)
    return () => { active = false; clearInterval(timer); setRegionLoading(false) }
  }, [magnetic, tool])

  const canToggleTrailSnap = tool === 'line' && !!details && !details.route.doNotSnap && !savingLine

  const settings = workspace.settings
  const variantLayers = useMemo<VariantLayer[]>(() => {
    if (details === null) return []
    const speeds = speedsOf(settings)
    return details.variants.map((variant, index) => ({
      stats: computeVariantStats(details, variant, index, speeds),
      color: lineColorCss(colors.get(variant.id) ?? defaultLineColor(index)),
      hidden: hidden.has(variant.id)
    }))
  }, [details, settings, colors, hidden])

  const activeLayer = variantLayers.find(layer => layer.stats.variant.id === activeVariantId) ?? null
  const active = activeLayer?.stats ?? null
  const selectedSegment = active?.segments.find(segment => segment.segment.id === selectedSegmentId) ?? null
  const selectedIds = useMemo(() => {
    if (rightPanel?.kind === 'wholeVariant') {
      return active?.variant.id === rightPanel.variantId ? new Set(active.variant.segmentIds) : NO_SEGMENTS
    }
    return selectedSegmentId === null ? NO_SEGMENTS : new Set([selectedSegmentId])
  }, [rightPanel, active, selectedSegmentId])

  useEffect(() => {
    if (rightPanel?.kind === 'wholeVariant' && rightPanel.variantId !== activeVariantId) setRightPanel(null)
  }, [rightPanel, activeVariantId])

  const routeLines = useMemo(() => details?.segments.map(segment => segment.geometry) ?? null, [details])

  const branchStarts = useMemo<Extract<BranchStart, { nodeId: number }>[]>(() => {
    if (!details || !active) return []
    const nodes = new Map(details.nodes.map(n => [n.id, n]))
    return active.nodes.map(step => {
      const n = nodes.get(step.nodeId)!
      return { nodeId: n.id, variantId: active.variant.id, index: step.prefixLength, label: step.label, point: [n.lng, n.lat] }
    })
  }, [details, active])

  const drawingEnds = useMemo(() => {
    const nodes = new Map(details?.nodes.map(node => [node.id, node]))
    const ordered = [activeLayer, ...variantLayers.filter(layer => layer !== activeLayer)]
    return ordered.flatMap(layer => {
      if (!layer || layer.hidden) return []
      return layer.stats.nodes.map((step, index, path) => {
        const node = nodes.get(step.nodeId)!
        return { nodeId: node.id, variantId: layer.stats.variant.id, index: step.prefixLength,
          point: [node.lng, node.lat] as Position, terminal: index === 0 || index === path.length - 1,
          label: layer.stats.letter, locked: layer.stats.variant.status === 'archived',
          approved: layer.stats.variant.status === 'approved' ? { id: layer.stats.variant.id, letter: layer.stats.letter } : undefined }
      })
    }).sort((a, b) => Number(b.terminal) - Number(a.terminal))
  }, [details, activeLayer, variantLayers])

  const drawingStarts = useMemo(() => drawingEnds.filter(end => end.terminal)
    .map(end => ({ ...end, extend: true as const })), [drawingEnds])
  const lineStarts = useMemo(() => [...drawingStarts, ...(activeLayer?.hidden ? [] : branchStarts)],
    [drawingStarts, activeLayer, branchStarts])

  const preview = tool !== 'snap' && rightPanel?.kind === 'segment' && snap?.phase === 'ready' && snap.segmentId === selectedSegmentId && snap.selected !== null
    ? snap.choices[snap.selected] : null

  const approvedLayer = variantLayers.find(layer => layer.stats.variant.status === 'approved')
  const snapApproval = selectedSegmentId !== null && approvedLayer?.stats.variant.segmentIds.includes(selectedSegmentId) ? approvedLayer.stats : undefined
  const snapWarning = snapApproval && `При привязке вариант ${snapApproval.letter} перейдёт в черновик.`

  function acceptChanges(saved: EditorDetails): void {
    clearSnap()
    setDetails(saved)
    setMoveTarget(null)
    setTool(current => current === 'snap' ? 'select' : current)
    setActiveVariantId(current => saved.variants.some(v => v.id === current) ? current : saved.variants[0]?.id ?? null)
    setSelectedSegmentId(current => saved.segments.some(seg => seg.id === current) ? current : null)
  }

  function afterNodeMove(saved: EditorDetails, nodeId: number) {
    if (!workspace.settings?.suggestResnap || saved.route.doNotSnap) return
    const previouslyBound = new Set(details?.segments.filter(s => (s.startNodeId === nodeId || s.endNodeId === nodeId) &&
      hadSnap(s)).map(s => s.id))
    const affected = saved.segments.filter(s => previouslyBound.has(s.id) && !s.doNotSnap)
    if (!affected.length) return
    toasts.show({ text: `Привязка снята с участков: ${affected.length}`,
      action: { label: 'Посмотреть', onClick: () => setDialog({ kind: 'resnap', ids: affected.map(s => s.id) }) } })
  }

  function variantForSegment(segmentId: number, hitVariant: number | null): number | null {
    return active?.variant.segmentIds.includes(segmentId) ? active.variant.id : hitVariant
  }

  function writable(segmentId: number): boolean {
    return !!details && !details.route.isArchive &&
      !details.variants.some(v => v.segmentIds.includes(segmentId) && v.status === 'archived')
  }

  const snapDisabledReason = !selectedSegment || rightPanel?.kind !== 'segment'
    ? 'Сначала выберите участок маршрута'
    : !details?.route.isArchive && !writable(selectedSegment.segment.id) ? 'Участок доступен только для чтения'
    : details?.route.doNotSnap || selectedSegment.segment.doNotSnap ? 'Для участка отключена привязка'
    : activeLayer?.hidden ? 'Сначала покажите вариант на карте'
    : tool === 'line' ? 'Сначала завершите рисование' : undefined

  useEffect(() => {
    if (tool !== 'snap') return
    if (snapDisabledReason || selectedSegmentId === null) {
      setTool('select')
      return
    }
    void searchSnap(selectedSegmentId)
    return clearSnap
  }, [tool, selectedSegmentId, snapDisabledReason, searchSnap, clearSnap])

  async function applyEdit(operation: () => Promise<EditorDetails>): Promise<void> {
    if (editing.current || savingLine) return
    editing.current = true
    setEditPending(true)
    try {
      const saved = await operation()
      acceptChanges(saved)
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
    } finally {
      editing.current = false
      setEditPending(false)
    }
  }

  function edit(segmentId: number, variantId: number | null, action: SegmentEdit): void {
    const segment = details?.segments.find(item => item.id === segmentId)
    if (!segment || !details || dialog || editing.current) return
    const approved = approvedLayer?.stats.variant
    let affected = approved?.segmentIds.includes(segmentId)
    if (action.kind === 'deleteSegment') affected = !!approved && approved.id === variantId
    if (approved && action.kind === 'shift') {
      const { geometries } = archiveShiftGeometry(details, [{ segmentId, offset: action.offset }], snappedNodeIds(details.segments))
      affected = approved.segmentIds.some(id => geometries.has(id))
    }
    const save = async () => {
      const saved = await window.maytrail.editSegment({
        ...action, routeId, segmentId, variantId, expected: segment.geometry.coordinates, confirmedVariantId: affected ? approved?.id : undefined
      })
      if (action.kind === 'deleteSegment') {
        setSelectedSegmentId(null)
        setRightPanel(null)
      }
      if (action.kind === 'applySnap') {
        const result = saved.snapResult
        if (action.candidate.partial && result) {
          const length = result.totalM < 1000
            ? `${Math.round(result.snappedM)} из ${Math.round(result.totalM)} м`
            : `${formatKm(result.snappedM)} из ${formatKm(result.totalM)} км`
          toasts.show({ kind: 'success', text: `Привязано ${length}. Остальное — без привязки.`,
            action: { label: 'Показать', onClick: () => {
              if (currentEdit.current !== saved.history.undo) {
                toasts.show({ text: 'После привязки маршрут изменился' })
                return
              }
              setActiveVariantId(variantId)
              selectSegment(result.segmentId, variantId)
              setFocusGeometry(saved.segments.find(s => s.id === result.segmentId)!.geometry)
            } } })
        } else {
          toasts.show({ kind: 'success', text: `Участок привязан · ${action.candidate.name}` })
        }
      }
      return saved
    }
    if (affected && approvedLayer && action.kind !== 'applySnap') {
      setDialog({ kind: 'confirmEdit', title: EDIT_TITLE[action.kind], letter: approvedLayer.stats.letter, save })
    } else void applyEdit(save)
  }

  function setSegmentDoNotSnap(value: boolean): void {
    if (selectedSegment) edit(selectedSegment.segment.id, activeVariantId, { kind: 'doNotSnap', value })
  }

  function applySnapCandidate(candidate: SnapCandidate): void {
    if (!selectedSegment) return
    edit(selectedSegment.segment.id, activeVariantId, { kind: 'applySnap', candidate })
  }

  function deleteNode(id: number): void {
    const node = details?.nodes.find(n => n.id === id)
    if (!details || !node || activeVariantId === null || dialog || editing.current || details.route.isArchive) return
    const from: Position = [node.lng, node.lat]
    const { segments, variants } = nodeConnections(details, id)
    if (variants.some(v => v.status === 'archived')) return
    const approved = approvedLayer && variants.some(v => v.id === approvedLayer.stats.variant.id)
      ? { id: approvedLayer.stats.variant.id, letter: approvedLayer.stats.letter } : undefined
    if (approved || segments.length > 1 || variants.length > 1) {
      const label = active?.nodes.find(n => n.nodeId === id)?.label ?? String(id)
      setDialog({ kind: 'deleteNode', target: { nodeId: id, variantId: activeVariantId, from, label, approved } })
      return
    }
    void applyEdit(() => window.maytrail.deleteRouteNode(routeId, id, from, activeVariantId))
  }

  function replay(direction: 'undo' | 'redo'): void {
    const id = details?.history[direction]
    if (id != null) void applyEdit(() => window.maytrail.replayRouteEdit(routeId, direction, id))
  }

  // Архивный трек поверх (макет E9): геометрия по запросу.
  const selectArchiveTrack = useCallback(
    (id: number | null) => {
      if (id === null) {
        setArchiveTrack(null)
        return
      }
      setArchiveTrack({ id, lines: [] })
      window.maytrail
        .getRouteTrack(id)
        .then(track => setArchiveTrack(current => (current?.id === id ? { id, lines: track.lines } : current)))
        .catch((reason: unknown) => toasts.show({ kind: 'error', text: describeError(reason) }))
    },
    [toasts]
  )

  const selectSegment = useCallback(
    (segmentId: number, variantId: number | null) => {
      if (variantId !== null && variantId !== activeVariantId) {
        // Щелчок по линии другого варианта делает его активным, если участок не общий.
        const inActive = active?.segments.some(segment => segment.segment.id === segmentId) ?? false
        if (!inActive) setActiveVariantId(variantId)
      }
      setTool(current => current === 'snap' ? 'select' : current)
      clearSnap()
      setSelectedSegmentId(segmentId)
      setRightPanel({ kind: 'segment' })
    },
    [activeVariantId, active, clearSnap]
  )

  // Esc закрывает панель справа, если не занят инструмент, меню или окно.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || tool !== 'select' || menu.menu !== null || dialog !== null) return
      if (layersOpen) setLayersOpen(false)
      else if (rightPanel !== null) {
        clearSnap()
        setRightPanel(null)
        setSelectedSegmentId(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [tool, menu.menu, dialog, layersOpen, rightPanel, clearSnap])

  function requestVariantDeletion(variantId: number): void {
    const stats = variantLayers.find(layer => layer.stats.variant.id === variantId)?.stats
    if (!stats || stats.variant.status === 'approved' || details?.route.isArchive || editing.current ||
        savingLine || dialog) return
    setDialog({ kind: 'variant', action: 'delete', id: variantId, title: stats.title })
  }

  function variantMenu(variantId: number): MenuEntry[] {
    const index = variantLayers.findIndex(layer => layer.stats.variant.id === variantId)
    const layer = variantLayers[index]
    if (layer === undefined) return []
    const currentColor = colors.get(variantId) ?? defaultLineColor(index)
    const takenBy = new Map<LineColorId, string>()
    variantLayers.forEach((other, otherIndex) => {
      if (other.stats.variant.id !== variantId) {
        takenBy.set(colors.get(other.stats.variant.id) ?? defaultLineColor(otherIndex), other.stats.letter)
      }
    })
    const isApproved = layer.stats.variant.status === 'approved'

    return [
      { kind: 'title', label: `Вариант ${layer.stats.letter} · «${layer.stats.title}»` },
      { label: 'Сделать активным', icon: 'route', shortcut: 'Enter', onSelect: () => setActiveVariantId(variantId) },
      { label: 'Переименовать', icon: 'pencil', shortcut: 'F2', disabled: details?.route.isArchive, onSelect: () => setDialog({ kind: 'variant', action: 'rename', id: variantId, title: layer.stats.title }) },
      {
        label: 'Цвет на карте',
        icon: 'sliders',
        submenu: [
          { kind: 'title', label: 'Цвет линии' },
          ...LINE_COLORS.map(color => {
            const owner = takenBy.get(color.id)
            return {
              label: owner !== undefined ? `${color.title} (занят ${owner})` : color.title,
              checked: color.id === currentColor,
              disabled: owner !== undefined,
              onSelect: () => setColors(current => new Map(current).set(variantId, color.id))
            }
          })
        ]
      },
      { label: 'Дублировать вариант', icon: 'copy', shortcut: 'Ctrl+D', disabled: details?.route.isArchive, onSelect: () => void applyEdit(async () => {
        const saved = await window.maytrail.manageVariant(routeId, variantId, { kind: 'duplicate' })
        setActiveVariantId(saved.variants[saved.variants.length - 1].id)
        return saved
      }) },
      { kind: 'separator' },
      {
        label: isApproved ? 'Вариант утверждён' : 'Утвердить вариант…',
        icon: 'checkCircle',
        disabled: layer.stats.variant.status !== 'draft' || details?.route.isArchive,
        onSelect: () => setDialog({ kind: 'approve', variantId })
      },
      {
        label: 'Сравнить…',
        icon: 'gitCompare',
        disabled: variantLayers.length < 2,
        onSelect: () => setDialog({ kind: 'compare', initialIds: variantLayers.length === 2
          ? [variantId, ...variantLayers.filter(v => v.stats.variant.id !== variantId).map(v => v.stats.variant.id)] : [variantId] })
      },
      {
        label: 'Экспорт варианта…',
        icon: 'download',
        shortcut: 'Ctrl+E',
        onSelect: () => setDialog({ kind: 'export', variantIds: [variantId] })
      },
      {
        label: layer.hidden ? 'Показать на карте' : 'Скрыть на карте',
        icon: layer.hidden ? 'eye' : 'eyeOff',
        shortcut: 'H',
        onSelect: () => toggleHidden(variantId)
      },
      { kind: 'separator' },
      { label: 'Перевести в архив', icon: 'archive', disabled: layer.stats.variant.status !== 'draft' || details?.route.isArchive, onSelect: () => setDialog({ kind: 'variant', action: 'archive', id: variantId, title: layer.stats.title }) },
      {
        label: 'Удалить вариант',
        icon: 'trash',
        shortcut: 'Del / ⌫',
        danger: true,
        disabled: isApproved || details?.route.isArchive,
        onSelect: () => requestVariantDeletion(variantId)
      }
    ]
  }

  function startBranch(start: BranchStart): void {
    if (savingLine || editing.current || dialog || details?.route.isArchive) return
    chooseTool('line')
    setActiveVariantId(start.variantId)
    setBranchStart(start)
  }

  function branchOnSegment(segmentId: number, variantId: number | null, edgeIndex: number, point: Position): void {
    const segment = details?.segments.find(s => s.id === segmentId)
    if (!segment || variantId === null || !writable(segmentId)) {
      toasts.show({ text: 'Выберите доступный для правки участок' })
      return
    }
    startBranch({ segmentId, variantId, edgeIndex, point, expected: segment.geometry.coordinates, label: 'Развилка',
      approved: approvedLayer?.stats.variant.segmentIds.includes(segmentId) ? { id: approvedLayer.stats.variant.id, letter: approvedLayer.stats.letter } : undefined })
  }


  function saveSurface(segment: SegmentStats, variantId: number, surface: Surface, range?: [number, number], confirmedVariantId?: number) {
    return window.maytrail.editSegment({ kind: 'surface', routeId, segmentId: segment.segment.id, variantId,
      expected: segment.segment.geometry.coordinates, expectedSurfaceIds: segment.segment.surfaces.map(f => f.id),
      surface, range, confirmedVariantId })
  }

  function changeSurface(segment: SegmentStats, variantId: number, whole?: Surface): void {
    const approved = variantLayers.find(layer => layer.stats.variant.status === 'approved' && layer.stats.variant.segmentIds.includes(segment.segment.id))
    if (whole && !approved) void applyEdit(() => saveSurface(segment, variantId, whole))
    else setDialog({ kind: 'surface', segment, variantId, whole, approved })
  }

  function canDeleteSegment(variantId: number | null): boolean {
    return !!details && !details.route.isArchive &&
      (variantId === null || details.variants.some(v => v.id === variantId && v.status !== 'archived'))
  }

  function selectWholeVariant(variantId: number): void {
    chooseTool('select')
    setActiveVariantId(variantId)
    if (hidden.has(variantId)) toggleHidden(variantId)
    setLayersOpen(false)
    setSelectedSegmentId(null)
    setRightPanel({ kind: 'wholeVariant', variantId })
  }

  function segmentMenu(segmentId: number, variantId: number | null, hit?: LineHit): MenuEntry[] {
    const variant = variantLayers.find(layer => layer.stats.variant.id === variantId)?.stats
    const segment = variant?.segments.find(item => item.segment.id === segmentId)
    const title = segment !== undefined ? `Участок ${segment.fromLabel} → ${segment.toLabel}` : 'Участок'
    return [
      { kind: 'title', label: title },
      { label: 'Вставить точку здесь', icon: 'circleDot', disabled: !writable(segmentId), onSelect: () => {
        if (hit) edit(segmentId, variantId, { kind: 'insert', ...hit })
        else chooseTool('point')
      } },
      { label: 'Начать ответвление здесь', icon: 'gitFork', shortcut: 'N', disabled: !writable(segmentId), onSelect: () => {
        if (hit) branchOnSegment(segmentId, variantId, hit.index, hit.splitPoint)
        else chooseTool('node')
      } },
      { label: 'Разделить участок', icon: 'scissors', shortcut: 'S', disabled: !writable(segmentId), onSelect: () => {
        if (hit) edit(segmentId, variantId, { kind: 'split', index: hit.index, point: hit.splitPoint })
        else chooseTool('split')
      } },
      { kind: 'separator' },
      { label: 'Привязать к тропам', icon: 'magnet', shortcut: 'M', disabled: !writable(segmentId) || segment?.segment.doNotSnap || details?.route.doNotSnap, onSelect: () => void searchSnap(segmentId) },
      { label: 'Не привязывать', icon: 'unlink', disabled: !writable(segmentId) || details?.route.doNotSnap, onSelect: () => edit(segmentId, variantId, { kind: 'doNotSnap', value: !segment?.segment.doNotSnap }) },
      {
        label: 'Покрытие',
        icon: 'layers',
        submenu: [
          { kind: 'title', label: 'Покрытие участка' },
          ...SURFACES.map(surface => ({
            label:
              surface === segment?.mainSurface && !segment.mixedSurface
                ? `${SURFACE_TITLE[surface]} · ${segment.surfaceSource}`
                : SURFACE_TITLE[surface],
            checked: surface === segment?.mainSurface && !segment.mixedSurface,
            disabled: !segment || !writable(segmentId),
            onSelect: () => { if (segment && variantId !== null) changeSurface(segment, variantId, surface) }
          })),
          { kind: 'separator' },
          { label: 'Задать для части участка…', icon: 'sliders', disabled: !segment || !writable(segmentId), onSelect: () => { if (segment && variantId !== null) changeSurface(segment, variantId) } },
          { label: 'Сбросить к данным OSM', icon: 'refresh',
            disabled: !writable(segmentId) || segment?.segment.state !== 'snapped' || !segment.segment.osmWayId,
            onSelect: () => { if (segment) edit(segmentId, variantId, { kind: 'resetOsmSurface', expectedSurfaceIds: segment.segment.surfaces.map(f => f.id) }) } }
        ]
      },
      { kind: 'separator' },
      { label: 'Выделить весь вариант', icon: 'route', shortcut: 'Ctrl+A', disabled: !variant || tool === 'line' || editPending,
        onSelect: () => { if (variant) selectWholeVariant(variant.variant.id) } },
      {
        label: 'Показать в списке участков',
        icon: 'barChart',
        onSelect: () => {
          selectSegment(segmentId, variantId)
          requestAnimationFrame(() => {
            const row = document.getElementById(`editor-segment-${segmentId}`)
            row?.scrollIntoView({ block: 'nearest' })
            row?.focus({ preventScroll: true })
          })
        }
      },
      { kind: 'separator' },
      { label: 'Удалить участок', icon: 'trash', shortcut: 'Del / ⌫', danger: true, disabled: !canDeleteSegment(variantId), onSelect: () => edit(segmentId, variantId, { kind: 'deleteSegment' }) }
    ]
  }

  function routeMenu(): MenuEntry[] {
    return [
      { label: details?.route.doNotSnap ? 'Разрешить привязку маршрута' : 'Не привязывать маршрут', icon: 'magnet',
        disabled: !details || details.route.isArchive, onSelect: () => {
          if (details) void window.maytrail.manageRoute(routeId, { kind: 'doNotSnap', value: !details.route.doNotSnap }).then(async () => {
            const fresh = await window.maytrail.getRouteDetails(routeId)
            clearSnap()
            setDetails(current => current && { ...current, route: fresh.route })
          }).catch(e => toasts.show({ text: describeError(e) }))
        } },
      { label: 'Экспорт маршрута…', icon: 'download', onSelect: () => void exportRoute(routeId) },
      { label: 'Экспорт вариантов…', icon: 'download', onSelect: () => setDialog({ kind: 'export' }) },
      {
        label: 'Статистика',
        icon: 'barChart',
        disabled: active === null,
        onSelect: () => setRightPanel({ kind: 'stats', tab: 'variant' })
      },
      { label: 'Переименовать', icon: 'pencil', disabled: !details, onSelect: () => setDialog({ kind: 'renameRoute' }) },
      { kind: 'separator' },
      ...(workspace.hasPassword ? [{ label: 'Заблокировать', icon: 'lock', shortcut: 'Ctrl+L', onSelect: workspace.lock } as const] : []),
      { label: 'Закрыть маршрут', icon: 'chevronLeft', onSelect: () => workspace.navigate({ name: 'routes' }) }
    ]
  }

  function toggleHidden(variantId: number): void {
    if (rightPanel?.kind === 'wholeVariant' && rightPanel.variantId === variantId) setRightPanel(null)
    setHidden(current => {
      const next = new Set(current)
      if (next.has(variantId)) next.delete(variantId)
      else next.add(variantId)
      return next
    })
  }

  const finishLine = useCallback((saved: EditorDetails, drawnVariantId: number) => {
    setDetails(saved)
    setActiveVariantId(drawnVariantId)
    setSelectedSegmentId(null)
    setTool('select')
    toasts.show({ kind: 'success', text: 'Сохранено' })
  }, [toasts])

  function chooseTool(next: ToolId, newVariant = false, nodeToMove: MoveTarget | null = null): void {
    if (savingLine || editing.current || dialog !== null) return
    if (next === 'snap') {
      if (snapDisabledReason) return
      if (details?.route.isArchive && selectedSegmentId !== null) {
        workspace.navigate({ name: 'compare', archiveId: routeId, routeId: null, variantId: null,
          startSnap: { segmentId: selectedSegmentId, variantId: activeVariantId } })
        return
      }
      setLayersOpen(false)
      if (tool === 'snap') next = 'select'
    }
    if (['line', 'point', 'node', 'split', 'move'].includes(next)) {
      if (!details) return
      if (details.route.isArchive) {
        toasts.show({ text: 'Для правки откройте рабочий маршрут' })
        return
      }
      if (next === 'line' || rightPanel?.kind === 'stats' || rightPanel?.kind === 'wholeVariant') setRightPanel(null)
      setLayersOpen(false)
    }
    setMoveTarget(nodeToMove)
    setNewVariantOnly(next === 'line' && newVariant)
    setBranchStart(null)
    clearSnap()
    setTool(next)
  }

  function onMapClick(): void {
    if (['line', 'point', 'node', 'split', 'move'].includes(tool)) return
    if (tool === 'snap') return
    setLayersOpen(false)
    if (rightPanel?.kind === 'segment' || rightPanel?.kind === 'wholeVariant') {
      setRightPanel(null)
      setSelectedSegmentId(null)
    }
  }

  function onSelectLayer(next: TileLayer): void {
    basemap.setLayer(next)
  }

  const statsOpen = rightPanel?.kind === 'stats' && active !== null
  const comparisonIds = rightPanel?.kind === 'stats' ? rightPanel.comparisonIds : undefined
  const compared = useMemo(() => comparisonIds
    ? variantLayers.filter(layer => comparisonIds.includes(layer.stats.variant.id))
    : variantLayers, [comparisonIds, variantLayers])
  const highlightComparison = rightPanel?.kind === 'stats' && rightPanel.tab === 'compare' &&
    rightPanel.differences === true && compared.length >= 2
  const renamingApproved = dialog?.kind === 'variant' && dialog.action === 'rename' &&
    details?.variants.some(v => v.id === dialog.id && v.status === 'approved')
  const approveTarget = dialog?.kind === 'approve' ? variantLayers.find(layer => layer.stats.variant.id === dialog.variantId) : undefined

  if (loadError !== null) {
    return (
      <div className="screen-error">
        <EmptyState icon="xCircle">Не удалось открыть маршрут: {loadError}</EmptyState>
        <Button icon="chevronLeft" onClick={() => workspace.navigate({ name: 'routes' })}>
          К списку маршрутов
        </Button>
      </div>
    )
  }

  return (
    <div className="editor-screen">
      <MapView
        layer={basemap.layer}
        layerRevision={basemap.layerRevision}
        onLayerUnavailable={basemap.onUnavailable}
        brightness={brightness}
        dimTiles={basemap.dimTiles}
        onMapClick={dialog?.kind === 'deleteNode' ? undefined : onMapClick}
      >
        <FitOnce lines={routeLines} />
        {dialog?.kind === 'deleteNode' ? (
          <DeleteNodePreview routeId={routeId} target={dialog.target} layers={variantLayers}
            onCancel={() => {
              const id = dialog.target.nodeId
              setDialog(null)
              requestAnimationFrame(() => document.querySelector<HTMLElement>(`.node-marker[data-node-id="${id}"]`)?.focus({ preventScroll: true }))
            }}
            onSaved={saved => { acceptChanges(saved); setDialog(null) }} />
        ) : <>
        {tool === 'line' && details !== null && (
          <LineDrawing magnetic={magnetic} tolerance={settings?.snapToleranceM ?? 25} onStatus={setDrawStatus}
            ends={drawingEnds}
            starts={newVariantOnly ? branchStarts : lineStarts}
            onAnchor={setBranchStart}
            initialStart={branchStart}
            routeId={routeId}
            existingVariantCount={details.variants.length}
            speed={speedsOf(settings).unknown}
            onSaving={setSavingLine}
            onSaved={finishLine}
          />
        )}
        {details !== null && (
          <RouteLayers
            interactive={tool !== 'line' && tool !== 'snap'}
            differences={highlightComparison}
            explicitMoveNodeId={explicitMove?.nodeId ?? null}
            moveNodes={(tool === 'move' || tool === 'select') && !details.route.isArchive && !editPending}
            onSegmentMove={(tool === 'select' || tool === 'move' && !explicitMove) && !details.route.isArchive && !editPending
              ? (id, variantId, offset) => edit(id, variantForSegment(id, variantId), { kind: 'shift', offset }) : undefined}
            onNodeDelete={deleteNode}
            onNodeMenu={(index, x, y, contextMenu) => {
              const start = branchStarts[index]
              if (!start || details.route.isArchive) return
              if (tool === 'node' && !contextMenu) {
                startBranch(start)
                return
              }
              if (!contextMenu) {
                if (tool === 'select') {
                  clearSnap()
                  setSelectedSegmentId(null)
                  setRightPanel(null)
                }
                return
              }
              const finish = drawingStarts.find(s => 'extend' in s && s.variantId === start.variantId && s.index === start.index && s.nodeId === start.nodeId)
              menu.openAt(x, y, [
                { kind: 'title', label: start.label },
                ...(finish ? [{ label: `Продолжить вариант ${finish.label}`, icon: 'pencil' as const,
                  disabled: finish.locked, onSelect: () => startBranch(finish) }] : []),
                { label: 'Начать ответвление отсюда', icon: 'gitFork', onSelect: () => startBranch(start) },
                { label: 'Переместить узел', icon: 'move', disabled: nodeConnections(details, start.nodeId).variants.some(v => v.status === 'archived'),
                  onSelect: () => chooseTool('move', false, start) },
                { label: 'Удалить узел', icon: 'trash', shortcut: 'Del / ⌫', danger: true,
                  disabled: nodeConnections(details, start.nodeId).variants.some(v => v.status === 'archived'),
                  onSelect: () => deleteNode(start.nodeId) }
              ])
            }}
            onNodeMove={(nodeId, to, distanceM) => {
              const node = details.nodes.find(n => n.id === nodeId)
              if (!node || editing.current || dialog) return
              setMoveTarget(null)
              const { variants } = nodeConnections(details, nodeId)
              if (variants.some(v => v.status === 'archived')) {
                toasts.show({ text: 'Узел входит в архивный вариант' })
                return
              }
              const from: Position = [node.lng, node.lat]
              const approved = variants.find(v => v.status === 'approved')
              if (approved) setDialog({ kind: 'move', move: { nodeId, from, to, distanceM, approvedVariantId: approved.id } })
              else void applyEdit(async () => {
                const saved = await window.maytrail.moveRouteNode(routeId, nodeId, from, to)
                afterNodeMove(saved, nodeId)
                return saved
              })
            }}
            details={details}
            variants={highlightComparison ? compared : variantLayers}
            activeVariantId={activeVariantId}
            selectedSegmentIds={!activeLayer?.hidden && (rightPanel?.kind === 'wholeVariant' || rightPanel?.kind === 'segment') ? selectedIds : NO_SEGMENTS}
            showSegmentLabels={showSegmentLabels}
            showHiddenDashed={showHiddenDashed}
            theme={basemap.theme}
            onSegmentClick={(id, variantId, hit) => {
              selectSegment(id, variantId)
              if (tool === 'node') branchOnSegment(id, variantForSegment(id, variantId), hit.index, hit.splitPoint)
              if (tool === 'split') {
                edit(id, variantForSegment(id, variantId), { kind: 'split', index: hit.index, point: hit.splitPoint })
              }
              if (tool === 'point') edit(id, variantForSegment(id, variantId), { kind: 'insert', ...hit })
            }}
            onSegmentContextMenu={(segmentId, variantId, x, y, hit) => {
              selectSegment(segmentId, variantId)
              menu.openAt(x, y, segmentMenu(segmentId, variantForSegment(segmentId, variantId), hit))
            }}
          />
        )}
        {selectedSegment && writable(selectedSegment.segment.id) && rightPanel?.kind === 'segment' &&
          (tool === 'select' || tool === 'point') && activeVariantId !== null && !hidden.has(activeVariantId) && (
          <VertexHandles
            points={selectedSegment.segment.geometry.coordinates}
            onEdit={action => edit(selectedSegment.segment.id, activeVariantId, action)}
            onMenu={(index, x, y) => menu.openAt(x, y, [{
              label: 'Начать ответвление здесь', icon: 'gitFork', onSelect: () => branchOnSegment(selectedSegment.segment.id, activeVariantId, index, selectedSegment.segment.geometry.coordinates[index])
            }, {
              label: 'Удалить точку', icon: 'trash', shortcut: 'Del / ⌫', danger: true,
              onSelect: () => edit(selectedSegment.segment.id, activeVariantId, { kind: 'remove', index })
            }])}
          />
        )}
        {showRoads && <OsmRoadLayer satellite={satellite} />}
        {tool === 'snap' && !snapDisabledReason && selectedSegment && snap?.phase === 'ready' && snap.segmentId === selectedSegmentId && (
          <SnapTargets keyboard labelOf={snapCandidateMetrics} geometryOf={snapLine} choices={snap.choices} onApply={applySnapCandidate} />
        )}
        {preview && <TrackOverlay lines={[{ type: 'LineString', coordinates: preview.points }, ...(preview.adjacentLines ?? [])]} dashed color="#db6718" theme={basemap.theme} />}
        {archiveTrack !== null && (
          <TrackOverlay
            lines={archiveTrack.lines}
            color="var(--line-archive)"
            label={String(archive.find(item => item.route.id === archiveTrack.id)?.route.year ?? '')}
            dashed
            theme={basemap.theme}
          />
        )}

        <EditorSidebar focusGeometry={focusGeometry}
          details={details}
          variants={variantLayers}
          active={active}
          selectedSegmentIds={selectedIds}
          online={online}
          onBack={() => workspace.navigate({ name: 'routes' })}
          onRouteMenu={element => menu.openBelow(element, routeMenu())}
          onAddVariant={() => chooseTool('line', true)}
          onActivateVariant={setActiveVariantId}
          onDeleteVariant={requestVariantDeletion}
          onToggleVariant={toggleHidden}
          onVariantMenu={(variantId, x, y) => menu.openAt(x, y, variantMenu(variantId))}
          onSelectSegment={segmentId => selectSegment(segmentId, activeVariantId)}
          onSegmentMenu={(segmentId, x, y) => {
            selectSegment(segmentId, activeVariantId)
            menu.openAt(x, y, segmentMenu(segmentId, activeVariantId))
          }}
          onOpenStats={() => setRightPanel({ kind: 'stats', tab: 'variant' })}
        />

        <div className="map-top-center">
          <MapToolbar magneticLine={magnetic} onToggleTrailSnap={canToggleTrailSnap ? () => setMagneticLine(value => !value) : undefined}
            tools={details?.route.isArchive ? ARCHIVE_EDITOR_TOOLS : EDITOR_TOOLS}
            snapDisabledReason={snapDisabledReason}
            active={tool}
            onSelect={chooseTool}
            onVariantShortcut={(shortcut, target) => {
              if (!active || tool === 'line' || savingLine || editPending || dialog) return false
              const row = target instanceof Element ? target.closest<HTMLElement>('.variant-row') : null
              const entries = menu.menu?.entries ?? variantMenu(row ? Number(row.dataset.variantId) : active.variant.id)
              const item = entries.find(entry => !entry.kind && entry.shortcut === shortcut)
              if (!item || item.kind || item.disabled || !item.onSelect) return false
              menu.close()
              item.onSelect()
              return true
            }}
            onSelectAll={active?.segments.length && tool !== 'line' && !editPending
              ? () => selectWholeVariant(active.variant.id) : undefined}
            onDeleteSegment={selectedSegment && rightPanel?.kind === 'segment' && !layersOpen && tool !== 'line' &&
              canDeleteSegment(activeVariantId) && !editPending
              ? () => edit(selectedSegment.segment.id, activeVariantId, { kind: 'deleteSegment' }) : undefined}
            onUndo={() => replay('undo')}
            onRedo={() => replay('redo')}
            canUndo={details?.history.undo != null && !editPending && tool !== 'line' && !dialog && !menu.menu}
            canRedo={details?.history.redo != null && !editPending && tool !== 'line' && !dialog && !menu.menu}
          />
          {!online && (
            <div className="offline-banner floating">
              <Icon name="wifiOff" size={15} />
              <strong>Нет сети</strong>
              <span>Подложки из кэша · привязка по загруженным дорогам OSM</span>
            </div>
          )}
        </div>

        {!statsOpen && (
          <div className="map-top-right">
            <div className="map-actions">
              <Button
                icon="history"
                className="floating"
                onClick={() => workspace.navigate({ name: 'compare', routeId, variantId: activeVariantId })}
              >
                Сравнить с архивом
              </Button>
              <Button variant="primary" icon="download" onClick={() => setDialog({ kind: 'export' })}>
                Экспорт
              </Button>
              <IconButton icon="settings" label="Настройки" className="floating icon-btn--surface" onClick={() => workspace.openSettings()} />
            </div>
            <BasemapSwitch layer={basemap.layer} onLayer={onSelectLayer}>
              <IconButton
                icon="layers"
                label="Слои и подложки"
                className="layers-toggle"
                active={layersOpen}
                onClick={() => setLayersOpen(open => !open)}
              />
            </BasemapSwitch>
            {layersOpen && (
              <LayerPanel
                layer={basemap.layer}
                showRoads={showRoads}
                onRoads={show => setRoadVisibility(current => ({ ...current, [roadView]: show }))}
                onLayer={onSelectLayer}
                unavailable={basemap.unavailable}
                archive={archive}
                archiveTrackId={archiveTrack?.id ?? null}
                onArchiveTrack={selectArchiveTrack}
                showSegmentLabels={showSegmentLabels}
                onSegmentLabels={setShowSegmentLabels}
                showHiddenDashed={showHiddenDashed}
                onShowHiddenDashed={setShowHiddenDashed}
                brightness={brightness}
                onBrightness={setBrightness}
                onPrefetchArea={area => { setLayersOpen(false); setDialog({ kind: 'prefetch', area }) }}
                onClose={() => setLayersOpen(false)}
              />
            )}
            {tool !== 'snap' && !layersOpen && rightPanel?.kind === 'segment' && selectedSegment !== null && active !== null && (
              <SegmentPanel
                segment={selectedSegment}
                approvalWarning={snapWarning}
                canEditGeometry={writable(selectedSegment.segment.id) && !editPending}
                routeDoNotSnap={details!.route.doNotSnap}
                choices={snap?.phase === 'ready' && snap.segmentId === selectedSegment.segment.id ? snap.choices : null}
                loading={snap?.phase === 'loading' && snap.segmentId === selectedSegment.segment.id ? snap.progress ?? {} : null}
                error={snap?.phase === 'error' && snap.segmentId === selectedSegment.segment.id ? snap.message : null}
                preview={preview}
                onChoose={chooseSnap}
                onSearch={() => void searchSnap(selectedSegment.segment.id)}
                onCancel={clearSnap}
                onApply={() => { if (preview) applySnapCandidate(preview) }}
                onSkip={setSegmentDoNotSnap}
                canEditSurface={writable(selectedSegment.segment.id)}
                onSurface={surface => changeSurface(selectedSegment, active.variant.id, surface)}
                variantLetter={active.letter}
                snapToleranceM={settings?.snapToleranceM ?? 25}
                onClose={() => {
                  clearSnap()
                  setRightPanel(null)
                  setSelectedSegmentId(null)
                }}
                onOpenSnapSettings={() => workspace.openSettings('snap')}
              />
            )}
          </div>
        )}

        {statsOpen && active !== null && rightPanel?.kind === 'stats' && (
          <div className="map-right-full">
            <StatsPanel
              differences={rightPanel.differences === true}
              onToggleDifferences={() => setRightPanel({ ...rightPanel, differences: !rightPanel.differences })}
              tab={compared.length >= 2 ? rightPanel.tab : 'variant'}
              onTab={tab => setRightPanel({ ...rightPanel, tab, differences: false })}
              active={active}
              variants={compared}
              onChooseVariants={variantLayers.length > 1 ? () => setDialog({ kind: 'compare', initialIds: compared.map(v => v.stats.variant.id) }) : undefined}
              speeds={speedsOf(settings)}
              onClose={() => setRightPanel(null)}
              onEditSpeeds={() => workspace.openSettings('speeds')}
            />
          </div>
        )}

        <div className="map-bottom-left">
          {tool !== 'select' && (
            <div className="tool-hint floating">
              <Icon name={TOOLS[tool].icon} size={15} />
              <strong>
                {tool === 'line' ? (branchStart && 'extend' in branchStart && branchStart.extend
                  ? `Продолжение варианта ${branchStart.label}` : 'Рисование линии') : TOOLS[tool].label}
              </strong>
              {tool === 'snap' ? (
                <span role="status" className="muted">
                  {editPending ? 'Сохраняем привязку…' : snap?.phase === 'error' ? snap.message
                    : snap?.phase === 'loading' && snap.progress?.retrying ? 'Повторяем загрузку троп…'
                    : snap?.phase === 'loading' && snap.progress ? `Загрузка троп · ${snap.progress.completed} из ${snap.progress.total}`
                    : snap?.phase !== 'ready' ? 'Ищем подходящие тропы…'
                    : snap.choices.length ? `${TOOLS.snap.hint} · 1–3 — выбрать, Enter — привязать. ${snapWarning ?? ''}`
                    : `В пределах ${settings?.snapToleranceM ?? 25} м подходящих троп нет`}
                </span>
              ) : explicitMove ? <span className="muted">Перетащите «{explicitMove.label}» · Esc — отмена</span>
                : <span className="muted">{savingLine ? 'Сохранение…' : tool === 'line' && magnetic ? drawStatus : TOOLS[tool].hint}</span>}
              {tool === 'snap' && snap?.phase === 'ready' && !snap.choices.length && snap.segmentId === selectedSegmentId && (
                <Button small disabled={editPending} onClick={() => setSegmentDoNotSnap(true)}>Не привязывать</Button>
              )}
              {tool === 'snap' && snap?.phase === 'error' && selectedSegmentId !== null && (
                <Button small onClick={() => void searchSnap(selectedSegmentId)}>Повторить поиск</Button>
              )}
              {tool === 'line' && (
                <label className="tool-hint__extra">
                  Прилипать к тропам <kbd>F</kbd>
                  <Toggle checked={magnetic} disabled={!canToggleTrailSnap} label="Прилипать к тропам"
                    title="Привязка во время рисования (F)" onChange={setMagneticLine} />
                </label>
              )}
              {tool === 'line' && magnetic && regionLoading && <span role="status">Загружаются тропы района</span>}
            </div>
          )}
          {active !== null && active.nodes.length > 0 && (
            <div className="timeline floating">
              <span className="section-label">Время от старта</span>
              <div className="timeline__nodes">
                {active.nodes.map(node => (
                  <div key={`${node.nodeId}-${node.label}`} className="timeline__node">
                    <span className="mono">{formatDuration(node.hours)}</span>
                    <span className="timeline__label">{node.label}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Панель статистики занимает правый край целиком — кнопки масштаба под ней не нужны. */}
        {!statsOpen && <MapZoomControls fitLines={routeLines ?? []} />}
        </>}
      </MapView>

      {menu.menu !== null && <Menu {...menu.menu} onClose={menu.close} />}
      {dialog?.kind === 'resnap' && (
        <Modal title="Перепривязка участков" onClose={() => setDialog(null)}>
          {details?.segments.filter(s => dialog.ids.includes(s.id) && s.state === 'snap_outdated').map(segment => {
            const owners = variantLayers.filter(v => v.stats.variant.segmentIds.includes(segment.id))
            const first = owners[0]?.stats
            const step = first?.segments.find(s => s.segment.id === segment.id)
            if (!first || !step) return null
            return <Button key={segment.id} disabled={!writable(segment.id)} onClick={() => {
              setDialog(null)
              setTool('select')
              setLayersOpen(false)
              selectSegment(segment.id, first.variant.id)
              void searchSnap(segment.id)
            }}>{step.fromLabel} → {step.toLabel} · {owners.map(v => v.stats.letter).join(', ')}</Button>
          })}
        </Modal>
      )}
      {dialog?.kind === 'prefetch' && (
        <Modal title="Работа без интернета" width={600} onClose={() => setDialog(null)}
          description="Дороги и тропы OSM и подложки для области — без сети в ней будут работать карта и привязка.">
          <AreaPrefetchForm initialArea={dialog.area} initialLabel="Видимая область" />
        </Modal>
      )}
      {dialog?.kind === 'confirmEdit' && <ActionDialog title={dialog.title + '?'} submitLabel={dialog.title}
        onClose={() => setDialog(null)} onSubmit={async () => acceptChanges(await dialog.save())}>
        <p>После правки вариант {dialog.letter} перейдёт из утверждённого в черновик.</p>
      </ActionDialog>}
      {dialog?.kind === 'move' && details && <MoveNodeDialog move={dialog.move} details={details}
        onSaved={saved => { acceptChanges(saved); afterNodeMove(saved, dialog.move.nodeId) }} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'renameRoute' && details && <RenameRouteDialog route={details.route}
        onClose={() => setDialog(null)} onSaved={async () => {
          const fresh = await window.maytrail.getRouteDetails(routeId)
          setDetails(current => current && { ...current, route: fresh.route })
        }} />}
      {dialog?.kind === 'variant' && <ActionDialog
        title={dialog.action === 'rename' ? 'Переименовать вариант' : dialog.action === 'archive' ? 'Перевести вариант в архив?' : 'Удалить вариант?'}
        focusSubmit={dialog.action === 'delete'}
        submitLabel={dialog.action === 'delete' ? 'Удалить' : dialog.action === 'archive' ? 'Перевести' : 'Сохранить'}
        initialName={dialog.action === 'rename' ? dialog.title : undefined} onClose={() => setDialog(null)}
        onSubmit={async name => {
          if (dialog.action === 'rename' && name === dialog.title) return
          acceptChanges(await window.maytrail.manageVariant(routeId, dialog.id, dialog.action === 'rename'
            ? { kind: 'rename', name, confirmedVariantId: renamingApproved ? dialog.id : undefined }
            : { kind: dialog.action }))
        }}>
        {renamingApproved && <p>При изменении названия утверждённый вариант «{dialog.title}» перейдёт в черновик.</p>}
        {dialog.action !== 'rename' && <p>{dialog.title}</p>}
      </ActionDialog>}
      {dialog?.kind === 'export' && details !== null && (
        <ExportDialog
          route={details.route}
          variants={variantLayers}
          initialVariantIds={dialog.variantIds}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'compare' && <CompareVariantsDialog variants={variantLayers} initialIds={dialog.initialIds}
        onClose={() => setDialog(null)} onCompare={ids => {
          setActiveVariantId(ids[0])
          setRightPanel({ kind: 'stats', tab: 'compare', comparisonIds: ids })
          setDialog(null)
        }} />}
      {dialog?.kind === 'surface' && <SurfaceDialog segment={dialog.segment} whole={dialog.whole} approved={dialog.approved?.stats.letter}
        onSave={async (surface, range) => acceptChanges(await saveSurface(dialog.segment, dialog.variantId, surface, range, dialog.approved?.stats.variant.id))}
        onClose={() => setDialog(null)} />}
      {approveTarget !== undefined && (
        <ApproveVariantDialog
          onApprove={async () => acceptChanges(await window.maytrail.manageVariant(routeId, approveTarget.stats.variant.id, {
            kind: 'approve', previousId: details?.variants.find(v => v.status === 'approved')?.id ?? null
          }))}
          target={approveTarget}
          current={variantLayers.find(layer => layer.stats.variant.status === 'approved')}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  )
}
