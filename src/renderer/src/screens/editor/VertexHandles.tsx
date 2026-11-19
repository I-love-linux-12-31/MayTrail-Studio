import { useEffect, useRef } from 'react'
import * as L from 'leaflet'
import type { Position } from '@shared/model'
import type { SegmentEdit } from '@shared/ipc'
import { useMap } from '../../components/MapView'

// Узлы на концах участка рисует RouteLayers. Эти маркеры меняют только форму линии.
export function VertexHandles({ points, onEdit, onMenu }: {
  points: Position[]
  onEdit: (edit: SegmentEdit) => void
  onMenu: (index: number, x: number, y: number) => void
}) {
  const { map, isCurrent } = useMap()
  const callbacks = useRef({ onEdit, onMenu })
  callbacks.current = { onEdit, onMenu }
  useEffect(() => {
    if (!isCurrent(map)) return
    const group = L.layerGroup().addTo(map)
    const line = points.map(([lng, lat]) => L.latLng(lat, lng))
    const preview = L.polyline([], { color: 'var(--accent)', interactive: false, dashArray: '4 4' }).addTo(group)
    const icon = L.divIcon({ className: 'vertex-handle', iconSize: [12, 12], iconAnchor: [6, 6] })
    for (let i = 1; i < line.length - 1; i++) {
      const label = `Точка ${i} · перетащить или удалить`
      const marker = L.marker(line[i], { icon, draggable: true, title: label, autoPanOnFocus: false }).addTo(group)
      marker.on('click', () => marker.getElement()?.focus({ preventScroll: true }))
      marker.on('drag', () => preview.setLatLngs([line[i - 1], marker.getLatLng(), line[i + 1]]))
      marker.on('dragend', () => {
        const point = marker.getLatLng().wrap()
        preview.setLatLngs([])
        marker.setLatLng(line[i])
        if (!point.equals(line[i])) callbacks.current.onEdit({ kind: 'move', index: i, point: [point.lng, point.lat] })
      })
      marker.on('contextmenu', (event: L.LeafletMouseEvent) => {
        L.DomEvent.stop(event.originalEvent)
        callbacks.current.onMenu(i, event.originalEvent.clientX, event.originalEvent.clientY)
      })
      const element = marker.getElement()
      element?.setAttribute('aria-label', label)
      element?.addEventListener('keydown', event => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return
        if (event.key === 'Delete' || event.key === 'Backspace') {
          event.preventDefault()
          event.stopPropagation()
          if (!event.repeat) callbacks.current.onEdit({ kind: 'remove', index: i })
        }
      })
    }
    return () => { group.remove() }
  }, [map, isCurrent, points])
  return null
}
