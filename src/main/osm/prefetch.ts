import { net } from 'electron'
import type { RouteDetails } from '@shared/ipc'
import type { Position } from '@shared/model'
import { DEFAULT_MAP_DISTRICT, type District } from '@shared/osm'
import { createOverpassFetcher, osmStatus, startOsmDownload } from './download'

function inside([lng, lat]: Position, area: District) {
  return lng >= area.minLng && lng <= area.maxLng && lat >= area.minLat && lat <= area.maxLat
}

function crosses(a: Position, b: Position, area: District) {
  // Интервал параметра вдоль ребра, попадающий в обе проекции района.
  let start = 0, end = 1
  const low = [area.minLng, area.minLat], high = [area.maxLng, area.maxLat]
  for (let axis = 0; axis < 2; axis++) {
    const delta = b[axis] - a[axis]
    if (delta === 0) {
      if (a[axis] < low[axis] || a[axis] > high[axis]) return false
      continue
    }
    const from = (low[axis] - a[axis]) / delta
    const to = (high[axis] - a[axis]) / delta
    start = Math.max(start, Math.min(from, to))
    end = Math.min(end, Math.max(from, to))
  }
  return start <= end
}

let lastAttempt: { routeId: number; district: string } | null = null

export function prefetchRouteRoads({ route, segments }: RouteDetails, opening = true, fetchWays = createOverpassFetcher()) {
  if (route.isArchive || route.doNotSnap || !net.isOnline()) return
  const { district, loadedDistrict, running } = osmStatus()
  const key = JSON.stringify(district)
  if (!opening && lastAttempt?.routeId === route.id && lastAttempt.district === key) return
  if (running) return
  if (loadedDistrict && inside([district.minLng, district.minLat], loadedDistrict) &&
      inside([district.maxLng, district.maxLat], loadedDistrict)) return

  const { minLat, maxLat, minLng, maxLng } = DEFAULT_MAP_DISTRICT
  const inDistrict = segments.length === 0
    ? inside([(minLng + maxLng) / 2, (minLat + maxLat) / 2], district)
    : segments.some(({ geometry, doNotSnap }) => !doNotSnap && geometry.coordinates.some((point, i, points) =>
      inside(point, district) || (i > 0 && crosses(points[i - 1], point, district))))
  if (!inDistrict) return

  lastAttempt = { routeId: route.id, district: key }
  startOsmDownload(district, fetchWays)
}
