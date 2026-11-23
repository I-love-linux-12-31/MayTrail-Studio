// Чтение маршрутов для экранов интерфейса: сводка для списка и архива по годам
// (экран «Маршруты») и полная структура маршрута для редактора.

import type { RouteDetails, RouteSummary, SegmentDetails, VariantSummary } from '@shared/ipc'
import type { Route, Segment, SegmentSurface } from '@shared/model'
import {
  getRoute,
  listNodesByRoute,
  listRoutes,
  listSegmentsByRoute,
  listSurfacesByRoute,
  listVariantSegments,
  reversedSegmentIds,
  listVariantsByRoute,
  polylineLengthM
} from './repository'

/** Сводка всех маршрутов базы (текущих и архивных). */
export function getRouteSummaries(): RouteSummary[] {
  return listRoutes(true).map(summarizeRoute)
}

/** Узлы, участки (с покрытием) и варианты маршрута. */
export function getRouteDetails(routeId: number): RouteDetails {
  const route = getRoute(routeId)
  if (!route) throw new Error(`Маршрут не найден: ${routeId}`)

  const surfacesBySegment = new Map<number, SegmentSurface[]>()
  for (const surface of listSurfacesByRoute(routeId)) {
    const list = surfacesBySegment.get(surface.segmentId)
    if (list) list.push(surface)
    else surfacesBySegment.set(surface.segmentId, [surface])
  }

  const segments: SegmentDetails[] = listSegmentsByRoute(routeId).map(segment => ({
    ...segment,
    lengthM: segmentLengthM(segment),
    surfaces: surfacesBySegment.get(segment.id) ?? []
  }))

  const variants = listVariantsByRoute(routeId).map(variant => {
    const links = listVariantSegments(variant.id)
    return { ...variant, segmentIds: links.map(link => link.segmentId), reversedSegmentIds: reversedSegmentIds(links) }
  })

  return { route, nodes: listNodesByRoute(routeId), segments, variants }
}

function summarizeRoute(route: Route): RouteSummary {
  const segments = listSegmentsByRoute(route.id)
  const lengthById = new Map(segments.map(segment => [segment.id, segmentLengthM(segment)]))

  const variants: VariantSummary[] = listVariantsByRoute(route.id).map(variant => ({
    id: variant.id,
    name: variant.name,
    status: variant.status,
    lengthM: listVariantSegments(variant.id).reduce((sum, link) => sum + (lengthById.get(link.segmentId) ?? 0), 0)
  }))

  // Длина маршрута — как в экспорте (src/main/routesIpc.ts): утверждённый
  // вариант, иначе первый, иначе все участки.
  const mainVariant = variants.find(variant => variant.status === 'approved') ?? variants[0]
  const totalM = [...lengthById.values()].reduce((sum, length) => sum + length, 0)
  const lengthM = mainVariant !== undefined ? mainVariant.lengthM : segments.length > 0 ? totalM : null

  return {
    route,
    variants,
    lengthM,
    segmentCount: segments.length,
    notMatchedCount: segments.filter(segment => segment.state === 'not_matched').length
  }
}

/** Длина участка: кэш из базы, а если его нет — по геометрии. */
export function segmentLengthM(segment: Segment): number {
  return segment.lengthM ?? polylineLengthM(segment.geometry.coordinates)
}
