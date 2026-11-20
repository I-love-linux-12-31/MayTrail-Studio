import { useEffect } from 'react'
import * as L from 'leaflet'
import { OSM_ROADS_MIN_ZOOM } from '@shared/osm'
import type { DrawingWay } from '@shared/magneticLine'
import { tileLayerDef } from '@shared/tileLayers'
import { useMap } from '../../components/MapView'
import { useToasts } from '../../components/Toasts'
import { describeError } from '../../lib/format'

export function OsmRoadLayer({ satellite }: { satellite: boolean }) {
  const { map, isCurrent } = useMap()
  const toasts = useToasts()

  useEffect(() => {
    if (!isCurrent(map)) return
    const currentMap = map
    const pane = 'osmRoads'
    if (!map.getPane(pane)) {
      const element = map.createPane(pane)
      element.style.zIndex = '350' // Между снимком и редактируемыми линиями маршрута.
      element.style.pointerEvents = 'none'
    }
    const group = L.layerGroup().addTo(map)
    const attribution = tileLayerDef('osm').attribution
    if (satellite) map.attributionControl.addAttribution(attribution)
    let generation = 0

    function draw(lines: DrawingWay[], style: L.PathOptions, outline?: L.PathOptions) {
      if (!lines.length) return
      const points = lines.map(line => line.coordinates.map(([lng, lat]) => L.latLng(lat, lng)))
      if (outline) L.polyline(points, { pane, interactive: false, ...outline }).addTo(group)
      L.polyline(points, { pane, interactive: false, ...style }).addTo(group)
    }

    function refresh() {
      const version = ++generation
      if (currentMap.getZoom() < OSM_ROADS_MIN_ZOOM) { group.clearLayers(); return }
      const b = currentMap.getBounds()
      void window.maytrail.osmLines({ minLat: b.getSouth(), minLng: b.getWest(), maxLat: b.getNorth(), maxLng: b.getEast() })
        .then(({ roads, trails }) => {
          if (generation !== version) return
          group.clearLayers()
          if (satellite) {
            draw(roads, { color: '#ffffff', weight: 1.5, opacity: 0.72 },
              { color: '#111111', weight: 3, opacity: 0.55 })
            draw(trails, { color: '#ffffff', weight: 2, opacity: 1, dashArray: '4 4' },
              { color: '#111111', weight: 3.5, opacity: 0.8 })
          } else {
            draw([...roads, ...trails], { color: '#47815c', weight: 3, opacity: 0.9, dashArray: '7 6' })
          }
        })
        .catch(e => { if (generation === version) toasts.show({ text: describeError(e) }) })
    }

    const unsubscribe = window.maytrail.onOsmLinesChanged(refresh)
    map.on('moveend', refresh)
    refresh()
    return () => {
      generation++
      unsubscribe()
      map.off('moveend', refresh)
      group.remove()
      if (satellite) map.attributionControl.removeAttribution(attribution)
    }
  }, [map, isCurrent, satellite, toasts])
  return null
}
