import * as L from 'leaflet'
import type { Position } from '@shared/model'

/** Захват за широкую область вокруг линии. За её пределами перетаскивается карта. */
export function enableTrackDrag(map: L.Map, group: L.LayerGroup, lines: L.LatLng[][],
  stroke: L.Polyline, label: L.Marker | undefined, commit: (offset: Position) => void, onPreview: (offset: Position) => void): () => void {
  const hit = L.polyline(lines, { weight: 20, opacity: 0, bubblingMouseEvents: false }).addTo(group)
  const labelOrigin = label?.getLatLng()
  return bindMapDrag(map, hit, offset => {
    onPreview(offset)
    const move = (p: L.LatLng) => L.latLng(p.lat + offset[1], p.lng + offset[0])
    stroke.setLatLngs(lines.map(line => line.map(move)))
    if (labelOrigin) label?.setLatLng(move(labelOrigin))
  }, commit)
}

export function bindMapDrag(map: L.Map, hit: L.Polyline | L.Marker, preview: (offset: Position) => void,
  commit: (offset: Position) => void, constrainWithShift = false): () => void {
  const path = hit.getElement() as SVGPathElement | HTMLElement
  const events: Pick<HTMLElement, 'addEventListener' | 'removeEventListener'> = path
  path.style.touchAction = 'none'
  let origin: L.Point
  let dragged = false
  let suppressClick = false
  let start: L.LatLng | null = null
  let pointerId: number | null = null
  let panEnabled = false
  let frame = 0
  let offset: Position = [0, 0]

  let lastMove: PointerEvent | null = null
  function key(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopImmediatePropagation()
      suppressClick = dragged
      reset()
    } else if (event.key === 'Shift' && lastMove) {
      updateOffset(lastMove, event.shiftKey)
    }
  }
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
    window.addEventListener('keydown', key, true)
    window.addEventListener('keyup', key, true)
    if (event.pointerType !== 'mouse') path.setPointerCapture(pointerId)
    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerup', up, true)
    path.style.cursor = 'grabbing'
  }
  function move(event: PointerEvent): void {
    if (!start || event.pointerId !== pointerId) return
    if (!dragged && map.mouseEventToContainerPoint(event).distanceTo(origin) < 3) return
    dragged = true
    lastMove = event
    updateOffset(event, event.shiftKey)
  }
  function updateOffset(event: PointerEvent, shift: boolean) {
    if (!start) return
    const point = map.mouseEventToLatLng(event)
    offset = [point.lng - start.lng, point.lat - start.lat]
    if (constrainWithShift && shift) {
      const delta = map.mouseEventToContainerPoint(event).subtract(origin)
      if (Math.abs(delta.x) >= Math.abs(delta.y)) offset[1] = 0
      else offset[0] = 0
    }
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; preview(offset) })
  }
  function reset(): void {
    if (pointerId === null) return
    const id = pointerId
    pointerId = null
    start = null
    lastMove = null
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', up, true)
    window.removeEventListener('keydown', key, true)
    window.removeEventListener('keyup', key, true)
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
  events.addEventListener('click', click, true)
  events.addEventListener('pointerdown', down)
  events.addEventListener('lostpointercapture', reset)
  events.addEventListener('pointercancel', reset)
  window.addEventListener('blur', reset)
  return () => {
    reset()
    events.removeEventListener('click', click, true)
    events.removeEventListener('pointerdown', down)
    events.removeEventListener('lostpointercapture', reset)
    events.removeEventListener('pointercancel', reset)
    window.removeEventListener('blur', reset)
  }
}
