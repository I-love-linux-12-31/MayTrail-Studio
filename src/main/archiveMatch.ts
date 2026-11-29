import type { ArchiveCandidate, ArchivePair, ArchiveSearch, WholeArchiveProgress, WholeArchiveSearch } from '@shared/archiveAlignment'
import { isPosition, type LineString } from '@shared/model'
import { variantLines } from '@shared/variantPath'
import { findSegmentsInBounds, getRoute, getSegment, listOsmWaysInBounds, listRouteIdsInBounds, listRoutes,
  listSegmentsByRoute, listVariantSegments, listVariantsByRoute, polylineLengthM, reversedSegmentIds } from './repository'
import { archiveSearch } from './archiveProjection'
import { compareMatches, lineMatcher } from './osm/snapping'
import { loadRoadCorridor } from './osm/segmentRoads'
import type { SnapProgress } from '@shared/osm'

/** Проверяет запрос: участок архивного трека, его линия из черновика и допуск. */
function readSource({ routeId, segmentId, tolerance, geometry }: WholeArchiveSearch) {
  if (!Number.isInteger(tolerance) || tolerance < 10 || tolerance > 100 ||
      geometry?.type !== 'LineString' || !Array.isArray(geometry.coordinates) ||
      geometry.coordinates.length < 2 || !geometry.coordinates.every(isPosition)) throw new Error('Проверьте участок и допуск сопоставления')
  const route = getRoute(routeId), segment = getSegment(segmentId)
  if (!route?.isArchive || segment?.routeId !== routeId) throw new Error('Выберите участок архивного трека')
  return { route, segment }
}

export async function searchArchiveSegment(request: ArchiveSearch, signal: AbortSignal,
  progress: (status: SnapProgress) => void): Promise<ArchiveCandidate[]> {
  const { routeId, tolerance, geometry, year } = request
  const { route, segment } = readSource(request)
  if (year === null) {
    if (route.doNotSnap || segment.doNotSnap) throw new Error('Для этого участка привязка к OSM отключена')
    const { bounds, match } = lineMatcher(geometry, tolerance, true)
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
  // Эталон — архивный трек, а не дорога: та же проекция, что в поиске по всему архиву.
  const { bounds, match } = lineMatcher(geometry, tolerance, true, undefined, archiveSearch)
  return findSegmentsInBounds(bounds, routeId).flatMap(s => {
    const name = routes.get(s.routeId)
    if (!name) return []
    const candidate = match(s.geometry)
    return candidate ? [{ ...candidate, key: String(s.id), name: `${year} · ${name} · #${s.id}`,
      reference: s.geometry, osmId: null }] : []
  }).sort(compareMatches)
}

/** Линии всех вариантов трека; без вариантов — все участки. */
function trackLines(routeId: number): LineString[] {
  const segments = listSegmentsByRoute(routeId)
  const variants = listVariantsByRoute(routeId)
  if (!variants.length) return variantLines(segments)
  const byId = new Map(segments.map(s => [s.id, s]))
  return variants.flatMap(variant => {
    const links = listVariantSegments(variant.id)
    return variantLines(links.map(link => byId.get(link.segmentId)!), reversedSegmentIds(links))
  })
}

/** Как долго поиск считает подряд, прежде чем отдать очередь событиям и сообщить о ходе. */
const SLICE_MS = 40

/**
 * Пара участку в каждом архивном треке, кроме его собственного (ФТ-10). Ничего
 * не меняет. Между треками уступает очередь: иначе отмена не дошла бы, а окно
 * не получало бы тайлы и ход поиска.
 */
export async function searchWholeArchive(request: WholeArchiveSearch, signal: AbortSignal,
  progress: (status: WholeArchiveProgress) => void): Promise<ArchivePair[]> {
  const { routeId, tolerance, geometry } = request
  readSource(request)
  const tracks = listRoutes(true).filter(route => route.isArchive && route.id !== routeId)
  const { bounds, matchWithRange } = lineMatcher(geometry, tolerance, true, undefined, archiveSearch)
  const nearby = new Set(listRouteIdsInBounds(bounds))
  const sourceM = polylineLengthM(geometry.coordinates)
  const pairs: ArchivePair[] = []
  let reported = 0, checked = 0
  async function report(): Promise<void> {
    progress({ checked, total: tracks.length, found: pairs.slice(reported) })
    reported = pairs.length
    await new Promise<void>(resolve => setTimeout(resolve))
    signal.throwIfAborted()
  }
  await report()
  let sliceStart = Date.now()
  for (const track of tracks) {
    if (nearby.has(track.id)) {
      let best: ArchivePair | undefined
      for (const line of trackLines(track.id)) {
        const hit = matchWithRange(line)
        if (!hit) continue
        const { result, meanDeviationM } = hit
        const overlap = Math.min(1, (result.toM - result.fromM) / sourceM)
        if (best && (overlap < best.overlap || (overlap === best.overlap && meanDeviationM >= best.meanDeviationM))) continue
        best = { ...result, key: String(track.id), name: track.name, year: track.year, reference: line, osmId: null,
          overlap, meanDeviationM }
      }
      if (best) pairs.push(best)
    }
    checked++
    if (checked === tracks.length || Date.now() - sliceStart >= SLICE_MS) {
      await report()
      sliceStart = Date.now()
    }
  }
  return pairs
}
