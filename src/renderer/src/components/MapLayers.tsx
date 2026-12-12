import { useEffect, useRef } from 'react'
import * as L from 'leaflet'
import { movableSegmentEnds, snappedNodeIds } from '@shared/variantPath'
import { polylineMidpoint } from '@shared/distance'
import { shiftedLine } from '@shared/archiveShift'
import type { RouteDetails } from '@shared/ipc'
import type { LineString, Position, Segment, SegmentState } from '@shared/model'
import { formatDuration, formatRouteKm } from '../lib/format'
import type { VariantStats } from '@shared/routeStats'
import { resolveCssColor } from '../lib/mapColors'
import { bindMapDrag, enableTrackDrag } from './trackDrag'
import { useMap } from './MapView'

// Слои маршрута на карте: варианты, узлы, архивные треки. Рисуются Leaflet
// внутри MapView и перерисовываются при смене данных, темы или карты.

export interface VariantLayer {
  stats: VariantStats
  /** CSS-цвет линии, может быть var(--…). */
  color: string
  hidden: boolean
}

export interface LineHit {
  index: number
  point: Position
  splitPoint: Position
}

function locateEdge(map: L.Map, vertices: L.LatLng[], event: L.LeafletMouseEvent): LineHit {
  const target = event.layerPoint
  let nearest = Infinity
  let index = 1
  let previous = map.latLngToLayerPoint(vertices[0])
  for (let i = 1; i < vertices.length; i++) {
    const next = map.latLngToLayerPoint(vertices[i])
    const distance = L.LineUtil.pointToSegmentDistance(target, previous, next)
    if (distance < nearest) {
      nearest = distance
      index = i
    }
    previous = next
  }
  const point = event.latlng.wrap()
  const a = vertices[index - 1], b = vertices[index]
  const projected = L.LineUtil.closestPointOnSegment(map.project(point), map.project(a), map.project(b))
  const cut = projected.distanceTo(map.project(a)) <= 3 ? a :
    projected.distanceTo(map.project(b)) <= 3 ? b : map.unproject(projected).wrap()
  return { index, point: [point.lng, point.lat], splitPoint: [cut.lng, cut.lat] }
}

interface RouteLayersProps {
  interactive?: boolean
  differences: boolean
  explicitMoveNodeId: number | null
  moveNodes: boolean
  onSegmentMove?: (id: number, variantId: number | null, delta: Position) => void
  onNodeDelete: (id: number) => void
  onNodeMenu: (index: number, x: number, y: number, contextMenu: boolean) => void
  onNodeMove: (nodeId: number, point: Position, distanceM: number) => void
  details: RouteDetails
  variants: VariantLayer[]
  activeVariantId: number | null
  selectedSegmentIds: ReadonlySet<number>
  /** Скрытые варианты пунктиром (макет E9); иначе скрытые не рисуются. */
  showSegmentLabels: boolean
  showHiddenDashed: boolean
  /** Меняется при смене темы — цвета линий берутся из CSS-переменных. */
  theme: string
  onSegmentClick: (segmentId: number, variantId: number | null, hit: LineHit) => void
  onSegmentContextMenu: (segmentId: number, variantId: number | null, x: number, y: number, hit: LineHit) => void
}

/** Состояние участка различается не только цветом (ТЗ 6.3): пунктир и значок. */
const STATE_MARK: Partial<Record<SegmentState, { svg: string; title: string }>> = {
  snap_outdated: {
    title: 'Привязка устарела',
    svg: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>'
  },
  not_matched: {
    title: 'Не сопоставлен',
    svg: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>'
  }
}

function stateMarkHtml(svg: string): string {
  return `<svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${svg}</svg>`
}

function addStateMark(group: L.LayerGroup, segment: Segment): void {
  const mark = STATE_MARK[segment.state]
  if (!mark) return
  const center = polylineMidpoint(segment.geometry.coordinates)
  if (!center) return
  L.marker([center[1], center[0]], {
    icon: L.divIcon({ className: 'state-mark', html: stateMarkHtml(mark.svg), iconSize: [20, 20], iconAnchor: [10, 24] }),
    title: mark.title, alt: mark.title, interactive: false, keyboard: false
  }).addTo(group)
}

export function TrackStateMarks({ segments }: { segments: Segment[] }) {
  const { map, isCurrent } = useMap()
  useEffect(() => {
    if (!isCurrent(map)) return
    const group = L.layerGroup().addTo(map)
    for (const segment of segments) addStateMark(group, segment)
    return () => { group.remove() }
  }, [map, segments])
  return null
}

export function RouteLayers({
  interactive = true, differences, moveNodes, explicitMoveNodeId, onNodeMove, onNodeMenu, onNodeDelete, onSegmentMove,
  details,
  variants,
  activeVariantId,
  selectedSegmentIds,
  showSegmentLabels, showHiddenDashed,
  theme,
  onSegmentClick,
  onSegmentContextMenu
}: RouteLayersProps) {
  const { map, isCurrent } = useMap()
  const handlersRef = useRef({ onSegmentClick, onSegmentContextMenu, onNodeMove, onNodeMenu, onNodeDelete, onSegmentMove })
  handlersRef.current = { onSegmentClick, onSegmentContextMenu, onNodeMove, onNodeMenu, onNodeDelete, onSegmentMove }

  const focusedNode = useRef<number | null>(null)
  const moveSegments = !!onSegmentMove
  useEffect(() => {
    if (!isCurrent(map)) return
    const group = L.layerGroup().addTo(map)
    const cleanups: (() => void)[] = []
    const preview = L.polyline([], { color: resolveCssColor('var(--accent)'), weight: 4, interactive: false }).addTo(group)
    const dragHint = L.tooltip({ direction: 'top', offset: [0, -12] })
    const segmentsById = new Map(details.segments.map(segment => [segment.id, segment]))

    const pinned = snappedNodeIds(details.segments)
    const locked = new Set(details.variants.filter(v => v.status === 'archived').flatMap(v => v.segmentIds))
    const lockedEnds = new Set(details.segments.filter(s => locked.has(s.id)).flatMap(s => [s.startNodeId, s.endNodeId]))
    const adjacent = new Map<number, RouteDetails['segments']>()
    for (const s of details.segments) {
      for (const id of new Set([s.startNodeId, s.endNodeId])) {
        const neighbors = adjacent.get(id) ?? []
        neighbors.push(s)
        adjacent.set(id, neighbors)
      }
    }
    function previewShift(nodeIds: number[], whole: number | null, delta: Position) {
      if (!delta[0] && !delta[1]) { preview.setLatLngs([]); return }
      const zero: Position = [0, 0]
      const affected = new Set(nodeIds.flatMap(id => adjacent.get(id) ?? []))
      if (whole !== null) affected.add(segmentsById.get(whole)!)
      const lines = Array.from(affected, s => shiftedLine(s, nodeIds.includes(s.startNodeId) ? delta : zero,
        s.id === whole ? delta : zero, nodeIds.includes(s.endNodeId) ? delta : zero)
        .coordinates.map(([lng, lat]) => L.latLng(lat, lng)))
      preview.setLatLngs(lines).bringToFront()
    }

    const marked = new Set<number>()
    function addSegmentLine(segmentId: number, color: string, options: { weight: number; dashArray?: string; opacity: number }, variantId: number | null): void {
      const segment = segmentsById.get(segmentId)
      if (!segment) return
      if (STATE_MARK[segment.state] && !marked.has(segment.id)) {
        addStateMark(group, segment)
        marked.add(segment.id)
      }
      const latlngs = segment.geometry.coordinates.map(([lng, lat]) => L.latLng(lat, lng))
      const dash = options.dashArray ?? (segment.state === 'not_snapped' ? '9 5' : segment.state === 'not_matched' ? '2 7' : undefined)
      L.polyline(latlngs, { color, weight: options.weight, opacity: options.opacity, dashArray: dash, interactive: false }).addTo(group)
      // Невидимая широкая линия — чтобы по участку было легко попасть мышью.
      if (!interactive) return
      const hit = L.polyline(latlngs, { color, weight: 14, opacity: 0, interactive: true })
      hit.on('click', event => {
        L.DomEvent.stopPropagation(event)
        handlersRef.current.onSegmentClick(segment.id, variantId, locateEdge(map!, latlngs, event))
      })
      hit.on('contextmenu', event => {
        L.DomEvent.preventDefault(event.originalEvent)
        handlersRef.current.onSegmentContextMenu(segment.id, variantId, event.originalEvent.clientX, event.originalEvent.clientY, locateEdge(map!, latlngs, event))
      })
      hit.addTo(group)
      const ends = movableSegmentEnds(segment, pinned)
      if (moveSegments && ends && !locked.has(segment.id) && !ends.some(id => lockedEnds.has(id))) {
        cleanups.push(bindMapDrag(map!, hit,
          delta => previewShift(ends, segmentId, delta),
          delta => handlersRef.current.onSegmentMove?.(segmentId, variantId, delta)))
      }
    }

    // Подсветка выбранных участков — под линиями.
    for (const id of selectedSegmentIds) {
      const selected = segmentsById.get(id)
      if (!selected) continue
      L.polyline(
        selected.geometry.coordinates.map(([lng, lat]) => L.latLng(lat, lng)),
        { color: resolveCssColor('var(--accent)'), weight: 12, opacity: 0.25, interactive: false }
      ).addTo(group)
    }

    if (variants.length === 0) {
      // Маршрут без вариантов: участки как есть, серым.
      const gray = resolveCssColor('var(--line-neighbor)')
      for (const segment of details.segments) addSegmentLine(segment.id, gray, { weight: 3, opacity: 0.9 }, null)
    }

    // Активный вариант — поверх остальных.
    const ordered = [...variants].sort(
      (a, b) => Number(a.stats.variant.id === activeVariantId) - Number(b.stats.variant.id === activeVariantId)
    )
    const shared = differences ? new Set(variants[0]?.stats.variant.segmentIds.filter(id =>
      variants.every(layer => layer.stats.variant.segmentIds.includes(id)))) : null
    const labeledSegments = new Set<number>()
    for (const layer of ordered) {
      if (!differences && layer.hidden && !showHiddenDashed) continue
      const active = layer.stats.variant.id === activeVariantId
      const color = resolveCssColor(layer.color)
      const style = layer.hidden
        ? { weight: 2.5, dashArray: '8 7', opacity: 0.55 }
        : { weight: active ? 4 : 3, opacity: active ? 1 : 0.85 }
      for (const stats of layer.stats.segments) {
        const id = stats.segment.id
        if (showSegmentLabels && !layer.hidden && !labeledSegments.has(id)) {
          labeledSegments.add(id)
          const center = polylineMidpoint(stats.segment.geometry.coordinates)
          if (center) L.tooltip({ permanent: true, interactive: false, direction: 'bottom', offset: [0, 6], className: 'segment-map-label' })
            .setLatLng([center[1], center[0]])
            .setContent(`${formatRouteKm(stats.lengthM)} км · ${formatDuration(stats.hours)}`).addTo(group)
        }
        const lineStyle = shared ? (shared.has(id) ? { weight: 2, opacity: 0.25 } : { weight: 6, opacity: 1 }) : style
        addSegmentLine(id, color, lineStyle, layer.stats.variant.id)
      }
    }

    // Узлы активного варианта с подписями «С», «1», «2»…, «Ф».
    const nodesById = new Map(details.nodes.map(node => [node.id, node]))
    const active = variants.find(layer => layer.stats.variant.id === activeVariantId)
    const activeNodes = active && !active.hidden ? active.stats.nodes : []
    // Свободные концы отдельных видимых треков остаются видны и при выборе соседнего трека.
    const labeledNodes = new Set(activeNodes.map(n => n.nodeId))
    if (interactive) for (const layer of ordered) {
      if (layer.hidden || layer === active) continue
      const path = layer.stats.nodes
      for (const [index, glyph] of [[0, 'С'], [path.length - 1, 'Ф']] as const) {
        const node = nodesById.get(path[index]?.nodeId)
        if (!node || labeledNodes.has(node.id)) continue
        labeledNodes.add(node.id)
        L.marker([node.lat, node.lng], { keyboard: false, interactive: false, opacity: 0.75,
          title: `${path[index].label} · вариант ${layer.stats.letter}`,
          icon: L.divIcon({ className: 'node-marker node-marker--edge', html: glyph, iconSize: [16, 16] })
        }).addTo(group)
      }
    }
    activeNodes.forEach((nodeTime, position) => {
      const node = nodesById.get(nodeTime.nodeId)
      if (!node) return
      const edge = position === 0 || position === activeNodes.length - 1
      const glyph = position === 0 ? 'С' : position === activeNodes.length - 1 ? 'Ф' : String(position)
      const marker = L.marker([node.lat, node.lng], {
        icon: L.divIcon({
          className: `node-marker${edge ? ' node-marker--edge' : ''}`,
          html: glyph,
          iconSize: [20, 20]
        }),
        title: pinned.has(node.id) ? `${nodeTime.label} · закреплён на тропе` : nodeTime.label,
        interactive, keyboard: interactive
      }).addTo(group)
      const openNodeMenu = (event: L.LeafletMouseEvent) => {
        L.DomEvent.stop(event.originalEvent)
        handlersRef.current.onNodeMenu(position, event.originalEvent.clientX, event.originalEvent.clientY, event.type === 'contextmenu')
      }
      const element = marker.getElement()
      if (element) {
        element.dataset.nodeId = String(node.id)
        if (focusedNode.current === node.id && moveNodes) element.focus({ preventScroll: true })
      }
      marker.on('click', (event: L.LeafletMouseEvent) => {
        marker.getElement()?.focus({ preventScroll: true })
        openNodeMenu(event)
      }).on('contextmenu', openNodeMenu)
      marker.getElement()?.addEventListener('keydown', event => {
        if (!moveNodes || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
            (event.key !== 'Delete' && event.key !== 'Backspace')) return
        event.preventDefault()
        event.stopPropagation()
        if (!event.repeat) handlersRef.current.onNodeDelete(node.id)
      })
      if (moveNodes && (explicitMoveNodeId === null || node.id === explicitMoveNodeId)) {
        element?.classList.add('leaflet-marker-draggable')
        const from = L.latLng(node.lat, node.lng)
        cleanups.push(bindMapDrag(map, marker, delta => {
          marker.setLatLng([node.lat + delta[1], node.lng + delta[0]])
          previewShift([node.id], null, delta)
          if (delta[0] || delta[1]) {
            const to = marker.getLatLng()
            dragHint.setLatLng(to).setContent(`Δ ${Math.round(from.distanceTo(to))} м · Shift — по оси`).addTo(group)
          } else group.removeLayer(dragHint)
        }, delta => {
          const to = L.latLng(node.lat + delta[1], node.lng + delta[0]).wrap()
          handlersRef.current.onNodeMove(node.id, [delta[0] ? to.lng : node.lng, to.lat], from.distanceTo(to))
        }, true))
      }
    })

    return () => {
      const element = document.activeElement
      focusedNode.current = element instanceof HTMLElement && element.matches('.node-marker') ? Number(element.dataset.nodeId) : null
      cleanups.forEach(cleanup => cleanup())
      group.remove()
    }
  }, [interactive, differences, moveNodes, explicitMoveNodeId, moveSegments, map, details, variants, activeVariantId, selectedSegmentIds, showSegmentLabels, showHiddenDashed, theme])

  return null
}

/** Попадание по линии архивного участка инструментом «Выбор». */
export function ArchiveSegmentPicker({ segments, onPick, onInsertMenu }: {
  segments: RouteDetails['segments']
  /** hit — место щелчка на линии участка (для «Разделить»). */
  onPick: (id: number, hit: LineHit) => void
  onInsertMenu?: (id: number, hit: LineHit, x: number, y: number) => void
}) {
  const { map, isCurrent } = useMap()
  const callbacks = useRef({ onPick, onInsertMenu })
  callbacks.current = { onPick, onInsertMenu }
  useEffect(() => {
    if (!isCurrent(map)) return
    const group = L.layerGroup().addTo(map)
    for (const s of segments) {
      const vertices = s.geometry.coordinates.map(([lng, lat]) => L.latLng(lat, lng))
      L.polyline(vertices, { weight: 14, opacity: 0, bubblingMouseEvents: false }).addTo(group)
        .on('click', (event: L.LeafletMouseEvent) => callbacks.current.onPick(s.id, locateEdge(map, vertices, event)))
        .on('contextmenu', (event: L.LeafletMouseEvent) => {
          L.DomEvent.stop(event.originalEvent)
          callbacks.current.onInsertMenu?.(s.id, locateEdge(map, vertices, event), event.originalEvent.clientX, event.originalEvent.clientY)
        })
    }
    return () => { group.remove() }
  }, [map, isCurrent, segments])
  return null
}

interface TrackOverlayProps {
  lines: LineString[]
  color: string
  /** Подпись у начала (или конца) трека — год. */
  label?: string
  labelAtEnd?: boolean
  dashed?: boolean
  weight?: number
  onShiftPreview?: (offset: Position) => void
  onShift?: (offset: Position) => void
  theme: string
}

/** Архивный трек поверх карты (ФТ-09, макеты E9, C1). */
export function TrackOverlay({ lines, color, label, labelAtEnd, dashed, theme, weight = 3, onShift, onShiftPreview }: TrackOverlayProps) {
  const { map, isCurrent } = useMap()

  const shiftRef = useRef({ onShift, onShiftPreview })
  shiftRef.current = { onShift, onShiftPreview }
  const draggable = !!onShift

  useEffect(() => {
    if (!isCurrent(map) || !lines.length) return
    const group = L.layerGroup()
    const resolved = resolveCssColor(color)
    const latlngs = lines.map(line => line.coordinates.map(([lng, lat]) => L.latLng(lat, lng)))
    const stroke = L.polyline(latlngs, {
      color: resolved,
      weight,
      opacity: 0.9,
      dashArray: dashed ? '7 6' : undefined,
      interactive: false
    }).addTo(group)
    let marker: L.Marker | undefined
    if (label !== undefined) {
      marker = L.marker(labelAtEnd ? latlngs[latlngs.length - 1].at(-1)! : latlngs[0][0], {
        icon: L.divIcon({ className: 'track-label', html: `<span style="background:${resolved}">${label}</span>`, iconSize: [0, 0] }),
        interactive: false,
        keyboard: false
      }).addTo(group)
    }
    group.addTo(map)
    const cleanup = draggable ? enableTrackDrag(map, group, latlngs, stroke, marker, delta => shiftRef.current.onShift?.(delta),
      delta => shiftRef.current.onShiftPreview?.(delta)) : undefined
    return () => {
      cleanup?.()
      group.remove()
    }
  }, [map, lines, color, label, labelAtEnd, dashed, theme, weight, draggable])

  return null
}

/** Подогнать карту под линии (маршрут, трек). */
export function fitToLines(map: L.Map, lines: LineString[], options?: L.FitBoundsOptions): void {
  const bounds = L.latLngBounds([])
  for (const line of lines) {
    for (const [lng, lat] of line.coordinates) bounds.extend([lat, lng])
  }
  if (bounds.isValid()) map.fitBounds(bounds, { padding: [60, 60], ...options })
}
