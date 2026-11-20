import { variantSteps } from '@shared/variantPath'
import { projectOnEdge } from '@shared/magneticLine'
import { isPosition, type OsmWay, type Surface } from '@shared/model'
import { openDatabase } from './database'
import {
  createNode,
  getOsmWay,
  createRoute,
  createSegment,
  createVariant,
  deleteVariant,
  getRoute,
  listNodesByRoute,
  listVariantsByRoute,
  polylineLengthM,
  listVariantSegments,
  reversedSegmentIds,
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
    if (request.archiveFrom !== undefined) startFromArchive(request.archiveFrom, route.id)
    if (request.copyFrom !== undefined) copyRouteContents(request.copyFrom, route.id)
    return route.id
  })()
}

/** Ссылки на участки назначения в направлении прохода через выбранный узел. */
function continuation(routeId: number, branch: ReturnType<typeof branchPrefix>, endNodeId: number, endVariantId: unknown) {
  const details = getRouteDetails(routeId)
  const target = details.variants.find(v => v.id === endVariantId)
  if (!target) throw new Error('Вариант назначения изменился')
  const byId = new Map(details.segments.map(s => [s.id, s]))
  const steps = variantSteps(target.segmentIds.map(id => byId.get(id)!), target.reversedSegmentIds)
  const departure = steps.findIndex(step => step.start === endNodeId)
  const arrival = steps.findIndex(step => step.end === endNodeId)
  if (arrival < 0 && departure < 0) throw new Error('Конечный узел больше не входит в выбранный вариант')
  // Две соседние части могут уже находиться в одном импортированном или ранее сохранённом варианте.
  if (target.status === 'draft' && branch.variantId === target.id && branch.extendVariantId === undefined) {
    const index = branch.prefix.length
    const beforeGap = steps[index - 1], afterGap = steps[index]
    if (beforeGap && afterGap?.beginsPart &&
        ((beforeGap.end === branch.node.id && afterGap.start === endNodeId) ||
         (beforeGap.end === endNodeId && afterGap.start === branch.node.id))) {
      return { ids: target.segmentIds.slice(index), reversedIds: target.reversedSegmentIds,
        bridge: { variantId: target.id, reverse: afterGap.start === branch.node.id } }
    }
  }
  const atStart = steps[0].start === endNodeId
  const atFinish = steps.at(-1)!.end === endNodeId
  const sourceNodes = new Set(branch.prefix.flatMap(id => {
    const segment = byId.get(id)!
    return [segment.startNodeId, segment.endNodeId]
  }))
  const joinTracks = branch.extendVariantId !== undefined && target.status === 'draft' && atStart !== atFinish
    && steps.every((step, i) => (!i || !step.beginsPart) && !sourceNodes.has(step.start) && !sourceNodes.has(step.end))

  if (joinTracks) {
    const reverse = branch.prepend ? !atFinish : !atStart
    const reversedIds = reverse ? target.segmentIds.filter((_, i) => !steps[i].reverse) : target.reversedSegmentIds
    return { ids: reverse ? [...target.segmentIds].reverse() : target.segmentIds, reversedIds, absorb: target.id }
  }
  // При ответвлении используем общий остаток пути до его финиша. Вариант назначения остаётся самостоятельным.
  let ids: number[] = []
  if (branch.prepend && arrival >= 0) {
    let from = arrival
    while (from > 0 && !steps[from].beginsPart) from--
    ids = target.segmentIds.slice(from, arrival + 1)
  } else if (!branch.prepend && departure >= 0) {
    let to = departure + 1
    while (to < steps.length && !steps[to].beginsPart) to++
    ids = target.segmentIds.slice(departure, to)
  }
  const used = new Set(branch.prefix)
  return { ids: ids.some(id => used.has(id)) ? [] : ids, reversedIds: target.reversedSegmentIds }
}

/** Рисование сохраняется одним действием, в новом варианте или в конце существующего. До этого вся линия живёт на карте. */
export function writeDrawnLine(request: unknown) {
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
    const endPoint = points.at(-1)!
    const endNode = request.endNodeId === undefined ? undefined
      : listNodesByRoute(routeId).find(node => node.id === request.endNodeId)
    if (request.endNodeId !== undefined && (!endNode || endNode.lng !== endPoint[0] || endNode.lat !== endPoint[1])) {
      throw new Error('Конечный узел изменился. Выберите его заново')
    }
    const branch = request.branch === undefined ? null : branchPrefix(routeId, request.branch, points[0], request.confirmedVariantId)
    const target = branch && endNode && request.endVariantId !== undefined
      ? continuation(routeId, branch, endNode.id, request.endVariantId) : undefined
    let start = branch?.node ?? createNode(routeId, lat, lng)
    const drawn: number[] = []
    for (const run of runs) {
      const [endLng, endLat] = points[run.end]
      const end = endNode && run === runs.at(-1) ? endNode : createNode(routeId, endLat, endLng)
      const coordinates = points.slice(run.start, run.end + 1)
      const lengthM = polylineLengthM(coordinates)
      const segment = createSegment({
        routeId, startNodeId: start.id, endNodeId: end.id, geometry: { type: 'LineString', coordinates },
        lengthM
      })
      if (run.parts.length) bindSegmentWays(segment.id, coordinates, run.parts)
      drawn.push(segment.id)
      start = end
    }
    const existing = branch?.prefix ?? []
    const adjoining = target?.ids ?? []
    const reversedIds = branch ? reversedSegmentIds(listVariantSegments(branch.variantId)).filter(id => existing.includes(id)) : []
    if (target) reversedIds.push(...target.reversedIds.filter(id => adjoining.includes(id)))
    if (branch?.prepend || target?.bridge?.reverse) {
      drawn.reverse()
      reversedIds.push(...drawn)
    }
    const ids = branch?.prepend ? [...adjoining, ...drawn, ...existing] : [...existing, ...drawn, ...adjoining]
    let variantId = target?.bridge?.variantId ?? branch?.extendVariantId ?? createVariant({ routeId }).id
    if (target?.absorb !== undefined) {
      const older = Math.min(variantId, target.absorb)
      deleteVariant(Math.max(variantId, target.absorb))
      variantId = older
    }
    setVariantSegments(variantId, ids, reversedIds)
    db.prepare("UPDATE route SET updated_at = datetime('now') WHERE id = ?").run(routeId)
    return { routeId, variantId }
  })()
}

export function drawRouteLine(request: unknown) {
  return getRouteDetails(writeDrawnLine(request).routeId)
}
