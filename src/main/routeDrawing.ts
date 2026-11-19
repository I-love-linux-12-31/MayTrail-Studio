import type { RouteDetails } from '@shared/ipc'
import { isPosition } from '@shared/model'
import { openDatabase } from './database'
import {
  createNode,
  createRoute,
  createSegment,
  createVariant,
  getRoute,
  listVariantsByRoute,
  polylineLengthM,
  setVariantSegments
} from './repository'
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

/** Завершение рисования создаёт вариант целиком. До этого вся линия живёт на карте. */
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
    const [endLng, endLat] = points[points.length - 1]
    const branch = request.branch === undefined ? null : branchPrefix(routeId, request.branch, points[0])
    const start = branch?.node ?? createNode(routeId, lat, lng)
    const end = createNode(routeId, endLat, endLng)
    const segment = createSegment({
      routeId,
      startNodeId: start.id,
      endNodeId: end.id,
      geometry: { type: 'LineString', coordinates: points },
      lengthM,
      doNotSnap: route.doNotSnap
    })
    const variant = createVariant({ routeId })
    setVariantSegments(variant.id, [...(branch?.prefix ?? []), segment.id])
    db.prepare("UPDATE route SET updated_at = datetime('now') WHERE id = ?").run(routeId)
    return getRouteDetails(routeId)
  })()
}
