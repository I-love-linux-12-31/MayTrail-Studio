import { useEffect, useState } from 'react'
import type { LineString } from '@shared/model'
import { useMap } from '../../components/MapView'
import { TrackOverlay } from '../../components/MapLayers'
import { useToasts } from '../../components/Toasts'
import { describeError } from '../../lib/format'

export function OsmRoadLayer({ theme }: { theme: 'light' | 'dark' }) {
  const { map, isCurrent } = useMap()
  const [lines, setLines] = useState<LineString[]>([])
  const toasts = useToasts()
  useEffect(() => {
    if (!isCurrent(map)) return
    const currentMap = map
    let generation = 0
    function refresh() {
      const version = ++generation
      if (currentMap.getZoom() < 13) { setLines([]); return }
      const b = currentMap.getBounds()
      void window.maytrail.osmLines({ minLat: b.getSouth(), minLng: b.getWest(), maxLat: b.getNorth(), maxLng: b.getEast() })
        .then(ways => { if (generation === version) setLines(ways) })
        .catch(e => { if (generation === version) toasts.show({ text: describeError(e) }) })
    }
    refresh()
    map.on('moveend', refresh)
    return () => { generation++; map.off('moveend', refresh) }
  }, [map, isCurrent, toasts])
  return <TrackOverlay lines={lines} color="#47815c" theme={theme} dashed />
}
