import { useEffect, useRef } from 'react'
import * as L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { Position } from '@shared/model'

// Район прогулки (ТЗ, раздел 7): 56,37°–57,06° с. ш., 60,14°–61,12° в. д.
const DISTRICT_BOUNDS = L.latLngBounds([56.37, 60.14], [57.06, 61.12])

/** Архивный трек, наложенный на карту для проверки импорта (ФТ-09). */
export interface MapOverlay {
  id: number
  name: string
  year: number
  coordinates: Position[]
}

interface MapViewProps {
  /** Импортированные архивные треки; при смене списка карта подстраивается под них. */
  overlays: MapOverlay[]
}

export function MapView({ overlays }: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<L.Map | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const map = L.map(container).fitBounds(DISTRICT_BOUNDS)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">участники OpenStreetMap</a>'
    }).addTo(map)
    mapRef.current = map

    return () => {
      mapRef.current = null
      map.remove()
    }
  }, [])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return

    const group = L.layerGroup()
    const bounds = L.latLngBounds([])
    for (const overlay of overlays) {
      const latlngs: L.LatLngExpression[] = overlay.coordinates.map(([lng, lat]) => [lat, lng])
      L.polyline(latlngs, {
        color: '#8b0000',
        weight: 3,
        opacity: 0.85,
        dashArray: '7 5'
      })
        .bindTooltip(`${overlay.name} · ${overlay.year}`)
        .addTo(group)
      for (const latlng of latlngs) bounds.extend(latlng as L.LatLngTuple)
    }
    group.addTo(map)
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [24, 24] })

    return () => {
      group.remove()
    }
  }, [overlays])

  return <div ref={containerRef} className="map-view" />
}
