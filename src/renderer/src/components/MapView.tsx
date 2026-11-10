import { useEffect, useRef } from 'react'
import * as L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { MapRoute } from '@shared/ipc'

// Район прогулки (ТЗ, раздел 7): 56,37°–57,06° с. ш., 60,14°–61,12° в. д.
const DISTRICT_BOUNDS = L.latLngBounds([56.37, 60.14], [57.06, 61.12])

interface MapViewProps {
  overlays: MapRoute[]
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
      const latlngs = overlay.lines.map(line => line.map(([lng, lat]): L.LatLngTuple => [lat, lng]))
      const tooltip = document.createElement('span')
      tooltip.textContent = `${overlay.name} · ${overlay.year}`
      const line = L.polyline(latlngs, {
        color: '#8b0000',
        weight: 3,
        opacity: 0.85,
        dashArray: '7 5'
      })
        .bindTooltip(tooltip)
        .addTo(group)
      bounds.extend(line.getBounds())
    }
    group.addTo(map)
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [24, 24] })

    return () => {
      group.remove()
    }
  }, [overlays])

  return <div ref={containerRef} className="map-view" />
}
