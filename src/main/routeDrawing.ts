import type { RouteDetails } from '@shared/ipc'
import { projectOnEdge } from '@shared/magneticLine'
import { isPosition, type OsmWay, type Surface } from '@shared/model'
import { openDatabase } from './database'
import {
  createNode,
  getOsmWay,
  createRoute,
  createSegment,
  createVariant,
  getRoute,
  listVariantsByRoute,
  polylineLengthM,
  setVariantSegments
} from './repository'
import { bindSegmentWays } from './osm/segmentBindings'
import { branchPrefix } from './routeTopology'
import { copyRouteContents, startFromArchive } from './routeManagement'
import { getRouteDetails } from './routeOverview'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function createEmptyRoute(request: unknown): number {
  if (!isRecord(request) || typeof request.name !== 'string' || !request.name.trim()) {
    throw new Error('Введите название маршрута')
  }
  const { year, doNotSnap } = request
  if (typeof year !== 'number' || !Number.isInteger(year) || year < 1900 || year > 2100) {
    throw new Error('Укажите год от 1900 до 2100')
  }
  if (typeof doNotSnap !== 'boolean') throw new Error('Не задан режим привязки')
  const name = request.name.trim()
  return openDatabase().transaction(() => {
    const route = createRoute({ name, year, doNotSnap })
    if (request.archiveFrom !== undefined && request.copyFrom !== undefined) throw new Error('Выберите одну основу маршрута')
    if (request.archiveFrom !== undefined) startFromArchive(request.archiveFrom, route.id, doNotSnap)
    if (request.copyFrom !== undefined) copyRouteContents(request.copyFrom, route.id)
    return route.id
  })()
}

/** Рисование сохраняется одним действием, в новом варианте или в конце существующего. До этого вся линия живёт на карте. */
export function drawRouteLine(request: unknown): RouteDetails {
  if (!isRecord(request) || typeof request.routeId !== 'number' || !Number.isSafeInteger(request.routeId)) {
    throw new Error('Не указан маршрут')
  }
  const { routeId, points, existingVariantCount } = request
  if (!Array.isArray(points) || points.length < 2 || !points.every(isPosition)) {
    throw new Error('Для линии нужны хотя бы две точки с корректными координатами')
  }
  const lengthM = polylineLengthM(points)
  if (lengthM === 0) throw new Error('Выберите две разные точки')

  const db = openDatabase()
  return db.transaction(() => {
    const route = getRoute(routeId)
    if (!route || route.isArchive) throw new Error('Откройте рабочий маршрут для рисования')
    if (listVariantsByRoute(routeId).length !== existingVariantCount) {
      throw new Error('Список вариантов изменился. Откройте маршрут заново')
    }
    const [lng, lat] = points[0]
    const edges = request.edges
    if (edges !== undefined && (!Array.isArray(edges) || edges.length !== points.length - 1)) {
      throw new Error('Точки и привязки линии расходятся')
    }
    const cache = new Map<string, OsmWay>()
    const runs: { start: number; end: number; parts: { osmId: string; surface: Surface; endIndex: number }[] }[] = []
    for (let i = 1; i < points.length; i++) {
      const edge = Array.isArray(edges) ? edges[i - 1] : null
      let way: OsmWay | undefined
      if (edge !== null) {
        if (route.doNotSnap || !isRecord(edge) || typeof edge.osmId !== 'string' ||
            typeof edge.index !== 'number' || !Number.isInteger(edge.index)) throw new Error('Некорректная привязка линии')
        way = cache.get(edge.osmId) ?? getOsmWay(edge.osmId)
        const a = way?.geometry.coordinates[edge.index - 1], b = way?.geometry.coordinates[edge.index]
        if (!way || !a || !b || [points[i - 1], points[i]].some(p => projectOnEdge(p, a, b).distance > 0.05)) {
          throw new Error('Геометрия тропы изменилась. Проверьте линию заново')
        }
        cache.set(way.osmId, way)
      }
      if (points[i - 1][0] === points[i][0] && points[i - 1][1] === points[i][1]) continue
      let run = runs.at(-1)
      if (!run || Boolean(run.parts.length) !== Boolean(way)) {
        run = { start: i - 1, end: i, parts: [] }
        runs.push(run)
      }
      run.end = i
      if (way) {
        const previous = run.parts.at(-1)
        const endIndex = i - run.start
        if (previous?.osmId === way.osmId) previous.endIndex = endIndex
        else run.parts.push({ osmId: way.osmId, surface: way.surface, endIndex })
      }
    }
    const branch = request.branch === undefined ? null : branchPrefix(routeId, request.branch, points[0])
    let start = branch?.node ?? createNode(routeId, lat, lng)
    const ids = [...(branch?.prefix ?? [])]
    for (const run of runs) {
      const [endLng, endLat] = points[run.end]
      const end = createNode(routeId, endLat, endLng)
      const coordinates = points.slice(run.start, run.end + 1)
      const lengthM = polylineLengthM(coordinates)
      const segment = createSegment({
        routeId, startNodeId: start.id, endNodeId: end.id, geometry: { type: 'LineString', coordinates },
        lengthM, doNotSnap: route.doNotSnap
      })
      if (run.parts.length) bindSegmentWays(segment.id, coordinates, run.parts)
      ids.push(segment.id)
      start = end
    }
    const variantId = branch?.extendVariantId ?? createVariant({ routeId }).id
    setVariantSegments(variantId, ids)
    db.prepare("UPDATE route SET updated_at = datetime('now') WHERE id = ?").run(routeId)
    return getRouteDetails(routeId)
  })()
}
