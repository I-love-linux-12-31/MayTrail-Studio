import * as L from 'leaflet'
import type { Position } from '@shared/model'

/** Захват за широкую область вокруг линии. За её пределами перетаскивается карта. */
export function enableTrackDrag(map: L.Map, group: L.LayerGroup, lines: L.LatLng[][],
  stroke: L.Polyline, label: L.Marker | undefined, commit: (offset: Position) => void, onPreview: (offset: Position) => void): () => void {
  const hit = L.polyline(lines, { weight: 20, opacity: 0, bubblingMouseEvents: false }).addTo(group)
  const path = hit.getElement() as SVGPathElement
  path.style.cursor = 'grab'
  path.style.touchAction = 'none'
  const labelOrigin = label?.getLatLng()
  let start: L.LatLng | null = null
  let pointerId: number | null = null
  let panEnabled = false
  let frame = 0
  let offset: Position = [0, 0]

  function preview(): void {
    const move = (p: L.LatLng) => L.latLng(p.lat + offset[1], p.lng + offset[0])
    onPreview(offset)
    stroke.setLatLngs(lines.map(line => line.map(move)))
    if (labelOrigin) label?.setLatLng(move(labelOrigin))
  }
  function down(event: PointerEvent): void {
    if (!event.isPrimary || event.button !== 0 || pointerId !== null) return
    event.preventDefault()
    event.stopPropagation()
    start = map.mouseEventToLatLng(event)
    pointerId = event.pointerId
    panEnabled = map.dragging.enabled()
    map.dragging.disable()
    path.setPointerCapture(pointerId)
    path.style.cursor = 'grabbing'
  }
  function move(event: PointerEvent): void {
    if (!start || event.pointerId !== pointerId) return
    const point = map.mouseEventToLatLng(event)
    offset = [point.lng - start.lng, point.lat - start.lat]
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; preview() })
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
    path.style.cursor = 'grab'
    if (panEnabled) map.dragging.enable()
    onPreview(offset)
    stroke.setLatLngs(lines)
    if (labelOrigin) label?.setLatLng(labelOrigin)
  }
  function up(event: PointerEvent): void {
    if (event.pointerId !== pointerId) return
    move(event)
    const delta = offset
    reset()
    if (delta[0] || delta[1]) commit(delta)
  }
  path.addEventListener('pointerdown', down)
  path.addEventListener('pointermove', move)
  path.addEventListener('pointerup', up)
  path.addEventListener('lostpointercapture', reset)
  path.addEventListener('pointercancel', reset)
  window.addEventListener('blur', reset)
  return () => {
    reset()
    path.removeEventListener('pointerdown', down)
    path.removeEventListener('pointermove', move)
    path.removeEventListener('pointerup', up)
    path.removeEventListener('lostpointercapture', reset)
    path.removeEventListener('pointercancel', reset)
    window.removeEventListener('blur', reset)
  }
}
