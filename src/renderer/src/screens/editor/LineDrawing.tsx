import { useEffect, useRef, useState } from 'react'
import * as L from 'leaflet'
import { drawingNetwork, type DrawingStep, type DrawingWay, type WayEdge } from '@shared/magneticLine'
import { OSM_ROADS_MIN_ZOOM } from '@shared/osm'
import type { Position } from '@shared/model'
import type { BranchAnchor, DrawLineRequest, EditorDetails } from '@shared/ipc'
import { ActionDialog } from '../../components/ActionDialog'
import { useMap } from '../../components/MapView'
import { useToasts } from '../../components/Toasts'
import { describeError, formatDuration, formatKm } from '../../lib/format'

export type BranchStart = BranchAnchor & { point: Position; label: string; locked?: boolean; approved?: { id: number; letter: string } }

interface LineDrawingProps {
  magnetic: boolean
  tolerance: number
  onStatus: (message: string) => void
  onAnchor: (anchor: BranchStart) => void
  ends: { nodeId: number; variantId: number; point: Position }[]
  starts: BranchStart[]
  initialStart: BranchStart | null
  routeId: number
  existingVariantCount: number
  speed: number
  onSaving: (saving: boolean) => void
  onSaved: (details: EditorDetails, drawnVariantId: number) => void
}

/** Черновые точки принадлежат инструменту, поэтому смена подложки их сохраняет, а Esc удаляет. */
export function LineDrawing(props: LineDrawingProps) {
  const { map, isCurrent } = useMap()
  const toasts = useToasts()
  const pointsRef = useRef<L.LatLng[]>(props.initialStart ? [L.latLng(props.initialStart.point[1], props.initialStart.point[0])] : [])
  const edgesRef = useRef<(WayEdge | null)[]>([])
  const marksRef = useRef(pointsRef.current.slice())
  const endAnchor = useRef<LineDrawingProps['ends'][number]>()
  const startRef = useRef(props.initialStart)
  const [confirmation, setConfirmation] = useState<{ letter: string; request: DrawLineRequest } | null>(null)
  const saving = useRef(false)
  const { magnetic, tolerance, onStatus, onAnchor, starts, ends, routeId, existingVariantCount, speed, onSaving, onSaved } = props

  useEffect(() => {
    if (!isCurrent(map)) return
    const points = pointsRef.current
    const canvas = map.getContainer()
    const doubleZoom = map.doubleClickZoom.enabled()
    map.doubleClickZoom.disable()
    canvas.classList.add('map-view__canvas--drawing')
    canvas.focus({ preventScroll: true })

    const group = L.layerGroup().addTo(map)
    const color = 'var(--accent)'
    const line = L.polyline(points, { color, interactive: false }).addTo(group)
    const tail = L.polyline([], { color, dashArray: '5 5', interactive: false }).addTo(group)
    const hint = L.tooltip({ direction: 'top', offset: [0, -12] })
    function mark(point: L.LatLng): void {
      L.circleMarker(point, { radius: 4, color, fillOpacity: 1, interactive: false }).addTo(group)
    }
    marksRef.current.forEach(mark)
    let meters = points.reduce((sum, point, index) => index ? sum + points[index - 1].distanceTo(point) : 0, 0)

    const ways = new Map<string, DrawingWay>()
    let network: ReturnType<typeof drawingNetwork> | undefined
    let paths: ReturnType<ReturnType<typeof drawingNetwork>['pathsFrom']> | undefined
    let source: Position | undefined
    let cursor: L.LatLng | undefined
    let generation = 0
    let availability = ''
    let lastStatus = ''
    const status = (message: string) => {
      if (message !== lastStatus) { lastStatus = message; onStatus(message) }
    }
    const pin = L.circleMarker([0, 0], { radius: 6, weight: 3, color: 'var(--accent)',
      fillColor: 'white', fillOpacity: 1, interactive: false, className: 'magnetic-target' })
    const xy = (p: L.LatLng): Position => [p.lng, p.lat]
    function resetSource() {
      const last = points.at(-1)
      const hit = last && network?.nearest(xy(last), tolerance)
      source = hit?.point
      paths = hit && network?.pathsFrom(hit)
    }
    async function refresh() {
      const token = ++generation
      network = undefined
      resetSource()
      const close = map!.getZoom() >= OSM_ROADS_MIN_ZOOM
      availability = close ? 'Ищем загруженные тропы…' : 'Приблизьте карту для выбора тропы'
      update()
      if (!close) return
      try {
        const b = map!.getBounds().pad(0.25)
        const { roads, trails } = await window.maytrail.osmLines({ minLat: b.getSouth(), minLng: b.getWest(), maxLat: b.getNorth(), maxLng: b.getEast() })
        if (token !== generation) return
        if (!points.length) ways.clear()
        for (const way of [...trails, ...roads]) ways.set(way.osmId, way)
        network = drawingNetwork(Array.from(ways.values()))
        availability = roads.length || trails.length ? '' : 'Здесь пока нет загруженных троп'
        resetSource()
      } catch (reason) {
        if (token !== generation) return
        availability = describeError(reason)
      }
      update()
    }
    const finishes = L.layerGroup().addTo(group)
    if (!points.length) for (const start of starts) {
      if (!('extend' in start) || !start.extend || start.locked) continue
      L.marker([start.point[1], start.point[0]], { interactive: false, keyboard: false,
        icon: L.divIcon({ className: 'node-marker node-marker--edge', html: start.index === 0 ? 'С' : 'Ф', iconSize: [20, 20] }) }).addTo(finishes)
    }
    function nearestAnchor<T extends { point: Position }>(at: L.LatLng, anchors: readonly T[]) {
      const cursorPoint = map!.latLngToLayerPoint(at)
      let nearest: T | undefined
      let best = 13
      for (const start of anchors) {
        const distance = cursorPoint.distanceTo(map!.latLngToLayerPoint([start.point[1], start.point[0]]))
        if (distance < best) { nearest = start; best = distance }
      }
      return nearest
    }
    function anchorHint(anchor: BranchStart) {
      if ('extend' in anchor && anchor.extend) {
        return anchor.locked ? `Вариант ${anchor.label} доступен только для просмотра` : `Продолжить вариант ${anchor.label} со стороны ${anchor.index === 0 ? 'старта' : 'финиша'}`
      }
      return `Начать ответвление от узла «${anchor.label}»`
    }
    function approachingTrail() {
      return points.length === 1 && startRef.current && 'extend' in startRef.current && startRef.current.extend && !source
    }
    function candidate(at: L.LatLng): DrawingStep[] | null {
      if (!magnetic) return [{ point: xy(at), edge: null }]
      if (availability || !network) return null
      const hit = network.nearest(xy(at), tolerance)
      if (!hit) { status('Наведите курсор ближе к тропе OSM'); return null }
      if (!points.length) return [{ point: hit.point, edge: null }]
      if (approachingTrail()) return [{ point: hit.point, edge: null }]
      const path = paths?.(hit)
      if (!path || !source) { status('Нет связного пути. Подведите линию ближе или смените режим.'); return null }
      return [{ point: source, edge: null }, ...path]
    }
    function drawingTarget(at: L.LatLng) {
      const start = points.length ? undefined : nearestAnchor(at, starts)
      const end = points.length ? nearestAnchor(at, ends) : undefined
      if (start) return { start, end, steps: [{ point: start.point, edge: null }] }
      const steps = candidate(end ? L.latLng(end.point[1], end.point[0]) : at)
      // Если узел чуть в стороне от тропы, только последний переход рисуется вручную.
      if (end && steps && magnetic) steps.push({ point: end.point, edge: null })
      return { start, end, steps }
    }
    function update(): void {
      group.removeLayer(pin)
      group.removeLayer(hint)
      tail.setLatLngs([])
      const target = cursor && drawingTarget(cursor)
      const anchor = target?.start
      if (anchor) {
        const at = L.latLng(anchor.point[1], anchor.point[0])
        hint.setLatLng(at).setContent(anchorHint(anchor)).addTo(group)
        pin.setLatLng(at).addTo(group)
        return
      }
      const steps = target?.steps
      if (magnetic && (availability || !cursor || steps)) status(availability || (!points.length && starts.some(s => 'extend' in s && !s.locked)
        ? 'Начните на свободном конце, чтобы продолжить вариант, или на тропе для нового' : 'Щелчок — по тропе · Enter — завершить'))
      if (!steps?.length) return
      const lastStep = steps[steps.length - 1].point
      const end = L.latLng(lastStep[1], lastStep[0])
      if (magnetic || target?.end) {
        pin.setLatLng(end).addTo(group)
        if (!points.length && cursor) {
          hint.setLatLng(end).setContent(`До тропы ${Math.round(cursor.distanceTo(end))} м`).addTo(group)
        }
      }
      const last = points.at(-1)
      if (!last) return
      const next = [last, ...steps.map(s => L.latLng(s.point[1], s.point[0]))]
      const extra = next.reduce((sum, point, i) => i ? sum + next[i - 1].distanceTo(point) : 0, 0)
      tail.setLatLngs(next)
      hint.setLatLng(end).setContent(
        `${target?.end ? 'Соединить с узлом · ' : magnetic && approachingTrail() ? 'Подход к тропе без привязки · ' : ''}+${formatKm(extra)} км · +${formatDuration(extra / 1000 / speed)} · всего ${formatKm(meters + extra)} км`
      ).addTo(group)
    }
    let accepted = false
    function click(event: L.LeafletMouseEvent): void {
      if (saving.current || event.originalEvent.detail > 1) return
      cursor = event.latlng.wrap()
      const { start: anchor, end, steps } = drawingTarget(cursor)
      if (anchor?.locked) {
        accepted = false
        toasts.show({ text: anchorHint(anchor) })
        return
      }
      accepted = !!steps
      if (!steps) { update(); return }
      if (anchor) {
        startRef.current = anchor
        onAnchor(anchor)
      }
      finishes.clearLayers()
      const size = points.length
      for (const { point: [lng, lat], edge } of steps) {
        const p = L.latLng(lat, lng), last = points.at(-1)
        if (last?.equals(p, 1e-12)) continue
        if (last) {
          meters += last.distanceTo(p)
          edgesRef.current.push(edge && { osmId: edge.osmId, index: edge.index })
        }
        points.push(p)
      }
      endAnchor.current = end
      if (end) points[points.length - 1] = L.latLng(end.point[1], end.point[0])
      if (points.length > size) {
        const last = points[points.length - 1]
        marksRef.current.push(last)
        mark(last)
        line.setLatLngs(points)
        resetSource()
      }
      update()
      canvas.focus({ preventScroll: true })
    }

    async function finish(): Promise<void> {
      if (saving.current) return
      if (points.length < 2) {
        toasts.show({ text: 'Поставьте хотя бы две точки' })
        return
      }
      saving.current = true
      onSaving(true)
      const start = startRef.current
      const request: DrawLineRequest = {
        routeId, existingVariantCount, endNodeId: endAnchor.current?.nodeId, endVariantId: endAnchor.current?.variantId, branch: start ?? undefined,
        edges: edgesRef.current.some(Boolean) ? edgesRef.current : undefined,
        points: points.map(({ lng, lat }) => [lng, lat])
      }
      if (start?.approved) {
        setConfirmation({ letter: start.approved.letter, request: { ...request, confirmedVariantId: start.approved.id } })
        return
      }
      try {
        const details = await window.maytrail.drawRouteLine(request)
        onSaved(details, details.drawnVariantId)
      } catch (reason) {
        toasts.show({ kind: 'error', text: describeError(reason) })
      } finally {
        saving.current = false
        onSaving(false)
      }
    }

    function key(event: KeyboardEvent): void {
      if (event.key === 'Enter' && !event.repeat) {
        event.preventDefault()
        void finish()
      }
    }
    function move(event: L.LeafletMouseEvent): void {
      if (!saving.current) { cursor = event.latlng.wrap(); update() }
    }
    function doubleClick(): void {
      if (!magnetic || accepted) void finish()
    }
    const leave = () => { cursor = undefined; update() }
    const unsubscribe = magnetic ? window.maytrail.onOsmLinesChanged(refresh) : undefined
    if (magnetic) { map.on('moveend', refresh); void refresh() }
    map.on({ click, mousemove: move, mouseout: leave, dblclick: doubleClick })
    canvas.addEventListener('keydown', key)
    return () => {
      generation++
      unsubscribe?.()
      map.off('moveend', refresh)
      canvas.removeEventListener('keydown', key)
      canvas.classList.remove('map-view__canvas--drawing')
      map.off({ click, mousemove: move, mouseout: leave, dblclick: doubleClick })
      group.remove()
      if (doubleZoom && canvas.classList.contains('leaflet-container')) map.doubleClickZoom.enable()
    }
  }, [map, isCurrent, magnetic, tolerance, onStatus, onAnchor, starts, ends, routeId, existingVariantCount, speed, onSaved, onSaving, toasts])

  if (!confirmation) return null
  return <ActionDialog title="Сохранить линию?" submitLabel="Сохранить" onClose={() => {
    setConfirmation(null)
    saving.current = false
    onSaving(false)
  }} onSubmit={async () => {
    const saved = await window.maytrail.drawRouteLine(confirmation.request)
    onSaved(saved, saved.drawnVariantId)
  }}>
    <p>После сохранения вариант {confirmation.letter} перейдёт из утверждённого в черновик.</p>
  </ActionDialog>
}
