import { useEffect, useRef } from 'react'
import * as L from 'leaflet'
import 'leaflet/dist/leaflet.css'

// Район прогулки (ТЗ, раздел 7): 56,37°–57,06° с. ш., 60,14°–61,12° в. д.
const DISTRICT_BOUNDS = L.latLngBounds([56.37, 60.14], [57.06, 61.12])

export function MapView() {
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const map = L.map(container).fitBounds(DISTRICT_BOUNDS)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">участники OpenStreetMap</a>'
    }).addTo(map)

    return () => {
      map.remove()
    }
  }, [])

  return <div ref={containerRef} className="map-view" />
}
