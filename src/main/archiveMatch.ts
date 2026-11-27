import type { ArchiveCandidate, ArchiveSearch } from '@shared/archiveAlignment'
import { isPosition } from '@shared/model'
import { findSegmentsInBounds, getRoute, getSegment, listOsmWaysInBounds, listRoutes } from './repository'
import { compareMatches, lineMatcher } from './osm/snapping'
import { loadRoadCorridor } from './osm/segmentRoads'
import type { SnapProgress } from '@shared/osm'

export async function searchArchiveSegment(request: ArchiveSearch, signal: AbortSignal,
  progress: (status: SnapProgress) => void): Promise<ArchiveCandidate[]> {
  const { routeId, segmentId, tolerance, geometry, year } = request
  if (!Number.isInteger(tolerance) || tolerance < 10 || tolerance > 100 ||
      geometry?.type !== 'LineString' || !Array.isArray(geometry.coordinates) ||
      geometry.coordinates.length < 2 || !geometry.coordinates.every(isPosition)) throw new Error('Проверьте участок и допуск сопоставления')
  const route = getRoute(routeId), segment = getSegment(segmentId)
  if (!route?.isArchive || segment?.routeId !== routeId) throw new Error('Выберите участок архивного трека')
  const { bounds, match } = lineMatcher(geometry, tolerance, true)
  if (year === null) {
    if (route.doNotSnap || segment.doNotSnap) throw new Error('Для этого участка привязка к OSM отключена')
    await loadRoadCorridor(geometry.coordinates, tolerance, signal, progress)
    signal.throwIfAborted()
    return listOsmWaysInBounds(bounds).flatMap(way => {
      const candidate = match(way.geometry)
      return candidate ? [{ ...candidate, key: way.osmId, name: way.tags.name || `OSM · ${way.osmId}`,
        reference: way.geometry, osmId: way.osmId }] : []
    }).sort(compareMatches)
  }
  if (!Number.isInteger(year) || year === route.year) throw new Error('Выберите соседний год')
  const routes = new Map(listRoutes(true).filter(r => r.isArchive && r.year === year).map(r => [r.id, r.name]))
  return findSegmentsInBounds(bounds, routeId).flatMap(s => {
    const name = routes.get(s.routeId)
    if (!name) return []
    const candidate = match(s.geometry)
    return candidate ? [{ ...candidate, key: String(s.id), name: `${year} · ${name} · #${s.id}`,
      reference: s.geometry, osmId: null }] : []
  }).sort(compareMatches)
}
