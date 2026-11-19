import { useEffect, useRef } from 'react'
import * as L from 'leaflet'
import type { Position } from '@shared/model'
import type { BranchAnchor, EditorDetails } from '@shared/ipc'
import { useMap } from '../../components/MapView'
import { useToasts } from '../../components/Toasts'
import { describeError, formatDuration, formatKm } from '../../lib/format'

export type BranchStart = BranchAnchor & { point: Position; label: string }

interface LineDrawingProps {
  starts: BranchStart[]
  initialStart: BranchStart | null
  routeId: number
  existingVariantCount: number
  speed: number
  onSaving: (saving: boolean) => void
  onSaved: (details: EditorDetails) => void
}

/** Черновые точки принадлежат инструменту, поэтому смена подложки их сохраняет, а Esc удаляет. */
export function LineDrawing(props: LineDrawingProps) {
  const { map, isCurrent } = useMap()
  const toasts = useToasts()
  const pointsRef = useRef<L.LatLng[]>(props.initialStart ? [L.latLng(props.initialStart.point[1], props.initialStart.point[0])] : [])
  const startRef = useRef(props.initialStart)
  const saving = useRef(false)
  const { starts, routeId, existingVariantCount, speed, onSaving, onSaved } = props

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
    points.forEach(mark)
    let meters = points.reduce((sum, point, index) => index ? sum + points[index - 1].distanceTo(point) : 0, 0)

    function preview(cursor: L.LatLng): void {
      const last = points[points.length - 1]
      if (!last) return
      const extra = last.distanceTo(cursor)
      tail.setLatLngs([last, cursor])
      hint.setLatLng(cursor).setContent(
        `+${formatKm(extra)} км · +${formatDuration(extra / 1000 / speed)} · всего ${formatKm(meters + extra)} км`
      )
      if (!group.hasLayer(hint)) group.addLayer(hint)
    }

    function click(event: L.LeafletMouseEvent): void {
      if (saving.current || event.originalEvent.detail > 1) return
      let point = event.latlng.wrap()
      if (points.length === 0) {
        const anchor = starts.find(s => event.layerPoint.distanceTo(map!.latLngToLayerPoint([s.point[1], s.point[0]])) <= 10)
        if (anchor) {
          startRef.current = anchor
          point = L.latLng(anchor.point[1], anchor.point[0])
          toasts.show({ text: `Ответвление от узла «${anchor.label}»` })
        }
      }
      const previous = points[points.length - 1]
      if (previous?.equals(point)) return
      if (previous) meters += previous.distanceTo(point)
      points.push(point)
      mark(point)
      line.setLatLngs(points)
      preview(point)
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
      try {
        const details = await window.maytrail.drawRouteLine({
          routeId, existingVariantCount, branch: startRef.current ?? undefined, points: points.map(({ lng, lat }) => [lng, lat])
        })
        onSaved(details)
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
      if (!saving.current) preview(event.latlng.wrap())
    }
    function doubleClick(): void {
      void finish()
    }
    map.on({ click, mousemove: move, dblclick: doubleClick })
    canvas.addEventListener('keydown', key)
    return () => {
      canvas.removeEventListener('keydown', key)
      canvas.classList.remove('map-view__canvas--drawing')
      map.off({ click, mousemove: move, dblclick: doubleClick })
      group.remove()
      if (doubleZoom && canvas.classList.contains('leaflet-container')) map.doubleClickZoom.enable()
    }
  }, [map, isCurrent, starts, routeId, existingVariantCount, speed, onSaved, onSaving, toasts])

  return null
}
