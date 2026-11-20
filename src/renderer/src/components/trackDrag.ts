import * as L from 'leaflet'
import type { Position } from '@shared/model'

/** Захват за широкую область вокруг линии. За её пределами перетаскивается карта. */
export function enableTrackDrag(map: L.Map, group: L.LayerGroup, lines: L.LatLng[][],
  stroke: L.Polyline, label: L.Marker | undefined, commit: (offset: Position) => void, onPreview: (offset: Position) => void): () => void {
  const hit = L.polyline(lines, { weight: 20, opacity: 0, bubblingMouseEvents: false }).addTo(group)
  const labelOrigin = label?.getLatLng()
  return bindLineDrag(map, hit, offset => {
    onPreview(offset)
    const move = (p: L.LatLng) => L.latLng(p.lat + offset[1], p.lng + offset[0])
    stroke.setLatLngs(lines.map(line => line.map(move)))
    if (labelOrigin) label?.setLatLng(move(labelOrigin))
  }, commit)
}

export function bindLineDrag(map: L.Map, hit: L.Polyline, preview: (offset: Position) => void,
  commit: (offset: Position) => void): () => void {
  const path = hit.getElement() as SVGPathElement
  path.style.touchAction = 'none'
  let origin: L.Point
  let dragged = false
  let suppressClick = false
  let start: L.LatLng | null = null
  let pointerId: number | null = null
  let panEnabled = false
  let frame = 0
  let offset: Position = [0, 0]

  function down(event: PointerEvent): void {
    if (!event.isPrimary || event.button !== 0 || pointerId !== null) return
    event.preventDefault()
    event.stopPropagation()
    dragged = false
    suppressClick = false
    origin = map.mouseEventToContainerPoint(event)
    start = map.mouseEventToLatLng(event)
    pointerId = event.pointerId
    panEnabled = map.dragging.enabled()
    map.dragging.disable()
    path.setPointerCapture(pointerId)
    path.style.cursor = 'grabbing'
  }
  function move(event: PointerEvent): void {
    if (!start || event.pointerId !== pointerId) return
    if (!dragged && map.mouseEventToContainerPoint(event).distanceTo(origin) < 3) return
    dragged = true
    const point = map.mouseEventToLatLng(event)
    offset = [point.lng - start.lng, point.lat - start.lat]
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; preview(offset) })
  }
  function reset(): void {
    if (pointerId === null) return
    const id = pointerId
    pointerId = null
    start = null
    cancelAnimationFrame(frame)
    frame = 0
    offset = [0, 0]
    if (path.hasPointerCapture(id)) path.releasePointerCapture(id)
    path.style.cursor = ''
    if (panEnabled) map.dragging.enable()
    if (dragged) preview(offset)
  }
  function up(event: PointerEvent): void {
    if (event.pointerId !== pointerId) return
    move(event)
    suppressClick = dragged
    const delta = offset
    reset()
    if (delta[0] || delta[1]) commit(delta)
  }
  const click = (event: MouseEvent) => {
    if (suppressClick) {
      event.stopImmediatePropagation()
      suppressClick = false
    }
  }
  path.addEventListener('click', click, true)
  path.addEventListener('pointerdown', down)
  path.addEventListener('pointermove', move)
  path.addEventListener('pointerup', up)
  path.addEventListener('lostpointercapture', reset)
  path.addEventListener('pointercancel', reset)
  window.addEventListener('blur', reset)
  return () => {
    reset()
    path.removeEventListener('click', click, true)
    path.removeEventListener('pointerdown', down)
    path.removeEventListener('pointermove', move)
    path.removeEventListener('pointerup', up)
    path.removeEventListener('lostpointercapture', reset)
    path.removeEventListener('pointercancel', reset)
    window.removeEventListener('blur', reset)
  }
}
