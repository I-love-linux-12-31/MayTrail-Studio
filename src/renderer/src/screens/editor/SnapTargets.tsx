import { useEffect, useRef } from 'react'
import * as L from 'leaflet'
import type { LineString, Position } from '@shared/model'
import { useMap } from '../../components/MapView'

// Радиус попадания в экранных пикселях. Географический допуск уже учтён при поиске.
const HIT_RADIUS = 8

export function SnapTargets<T extends { name: string; partial: boolean; points: Position[] }>({ choices, geometryOf, onApply }: {
  choices: T[]
  geometryOf: (candidate: T) => LineString
  onApply: (candidate: T) => void
}) {
  const { map, isCurrent } = useMap()
  const applyRef = useRef(onApply)
  applyRef.current = onApply

  useEffect(() => {
    if (!isCurrent(map) || !choices.length) return
    const pane = 'snapTargets'
    if (!map.getPane(pane)) {
      const element = map.createPane(pane)
      element.style.zIndex = '450'
      element.style.pointerEvents = 'none'
    }
    const group = L.layerGroup().addTo(map)
    const available: L.PolylineOptions = { pane, interactive: false, color: '#008a86', weight: 3, opacity: 0.85 }
    const targets = choices.map(candidate => {
      const line = L.polyline(geometryOf(candidate).coordinates.map(([lng, lat]) => L.latLng(lat, lng)), available)
      return { candidate, line: line.addTo(group) }
    })
    let hovered: typeof targets[number] | null = null
    const preview = L.polyline([], { pane, interactive: false, color: '#ff4f1f', weight: 5 })
    const tooltip = L.tooltip({ direction: 'top', offset: [0, -8] })
    const container = map.getContainer()

    function nearest(point: L.Point) {
      let best: typeof hovered = null
      let distance = HIT_RADIUS
      for (const target of targets) {
        const hit = target.line.closestLayerPoint(point)
        if (!hit) continue
        const pixels = point.distanceTo(hit)
        if (pixels < distance) { best = target; distance = pixels }
      }
      return best
    }

    function highlight(target: typeof hovered) {
      if (target === hovered) return
      hovered?.line.setStyle(available)
      preview.remove()
      tooltip.remove()
      hovered = target
      container.classList.toggle('map-view--snap-target', !!target)
      if (!target) return
      target.line.setStyle({ color: '#ff4f1f', weight: 3.5, opacity: 1 }).bringToFront()
      preview.setLatLngs(target.candidate.points.map(([lng, lat]) => L.latLng(lat, lng))).addTo(group).bringToFront()
      const label = document.createElement('span')
      label.textContent = target.candidate.name + (target.candidate.partial ? ' · часть участка' : ' · весь участок')
      tooltip.setContent(label)
    }

    const move = (event: L.LeafletMouseEvent) => {
      const target = nearest(event.layerPoint)
      highlight(target)
      if (target) tooltip.setLatLng(event.latlng).addTo(map)
    }
    const click = (event: L.LeafletMouseEvent) => {
      const target = nearest(event.layerPoint)
      if (target) applyRef.current(target.candidate)
    }
    const clear = () => highlight(null)
    map.on('mousemove', move).on('click', click).on('movestart zoomstart', clear)
    container.addEventListener('mouseleave', clear)
    return () => {
      map.off('mousemove', move).off('click', click).off('movestart zoomstart', clear)
      container.removeEventListener('mouseleave', clear)
      container.classList.remove('map-view--snap-target')
      tooltip.remove()
      group.remove()
    }
  }, [map, isCurrent, choices, geometryOf])
  return null
}
