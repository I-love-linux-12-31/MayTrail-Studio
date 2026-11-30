import { hadSnap } from '@shared/model'
import type { LineString, Position, Segment, Variant } from '@shared/model'
import { snappedNodeIds } from '@shared/variantPath'
import type { SnapCandidate } from '@shared/osm'
import { bboxOf, deleteSurface, getRoute, getSegment, getSettings, listOsmWaysInBounds,
  listSurfacesBySegment, polylineLengthM, updateSegment } from '../repository'
import { connectedWayChains, tracedWayChains } from './wayChains'
import { getRouteDetails } from '../routeOverview'
import { movedEndsGeometry, writeMovedNodes } from '../routeMovement'
import { bindSegmentWays } from './segmentBindings'
import { resizeSurfaceIntervals } from '../surfaceEditing'
import { splitSegment } from '../routeTopology'

export interface Sample {
  point: Position
  meters: number
  edge: number
}
export interface Projection {
  point: Position
  at: number
  distance: number
}

/** Как отсчёты участка проецируются на линию-эталон. */
export interface LineSearch {
  /** Ближайшая точка линии. Дальше допуска расстояние может быть бесконечным. */
  finder(line: Position[]): (point: Position) => Projection
  /** Проекции отсчётов и номера тех, перед которыми совпадение обязано прерваться. */
  project(source: Sample[], line: Position[]): { projections: (Projection | null)[]; breaks?: ReadonlySet<number> }
}

export const METERS_PER_DEGREE = 111195

function between(a: Position, b: Position, t: number): Position {
  if (t === 0) return a
  if (t === 1) return b
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}
function samples(points: Position[], step: number): Sample[] {
  const result: Sample[] = [{ point: points[0], meters: 0, edge: 1 }]
  let meters = 0
  for (let i = 1; i < points.length; i++) {
    const length = polylineLengthM([points[i - 1], points[i]])
    if (!length) continue
    const count = Math.ceil(length / step)
    for (let j = 1; j <= count; j++) {
      const fraction = j / count
      const point = j === count ? points[i] : between(points[i - 1], points[i], fraction)
      result.push({ point, meters: meters + length * fraction, edge: i })
    }
    meters += length
  }
  return result
}
export function nearest(p: Position, line: Position[], scale: number): Projection {
  let best: Projection = { distance: Infinity, point: line[0], at: 0 }
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i]
    const x = (b[0] - a[0]) * scale, y = (b[1] - a[1]) * METERS_PER_DEGREE
    const dx = (p[0] - a[0]) * scale, dy = (p[1] - a[1]) * METERS_PER_DEGREE
    const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (x * x + y * y || 1)))
    const distance = Math.hypot(dx - x * t, dy - y * t)
    if (distance < best.distance) best = { distance, at: i - 1 + t, point: distance < 1e-7 && t > 0 && t < 1 ? p : between(a, b, t) }
  }
  return best
}
/** Перебор всех рёбер эталона: для дорог OSM и одиночных участков. */
function fullSearch(tolerance: number, scale: number): LineSearch {
  return {
    finder: line => point => nearest(point, line, scale),
    project(source, line) {
      const box = bboxOf({ type: 'LineString', coordinates: line })
      return { projections: source.map(({point: [x, y]}) =>
        x < box.minLng - tolerance / scale || x > box.maxLng + tolerance / scale ||
        y < box.minLat - tolerance / METERS_PER_DEGREE || y > box.maxLat + tolerance / METERS_PER_DEGREE
          ? null : nearest([x, y], line, scale)) }
    }
  }
}

/** Расстояния вдоль кольца нужны, чтобы отличить проход через стык от смены направления. */
function ringDistances(line: Position[]): number[] | undefined {
  const first = line[0], last = line[line.length - 1]
  if (line.length < 4 || first[0] !== last[0] || first[1] !== last[1]) return
  const meters = [0]
  for (let i = 1; i < line.length; i++) meters.push(meters[i - 1] + polylineLengthM([line[i - 1], line[i]]))
  return meters
}

function unwrapRing(projections: (Projection | null)[], meters: number[]) {
  const edges = meters.length - 1, half = meters[edges] / 2
  let previous: number | undefined, lap = 0
  for (const projection of projections) {
    if (!projection) { previous = undefined; lap = 0; continue }
    const edge = Math.min(Math.floor(projection.at), edges - 1)
    const atM = meters[edge] + (meters[edge + 1] - meters[edge]) * (projection.at - edge)
    if (previous !== undefined) {
      if (atM - previous > half) lap--
      if (previous - atM > half) lap++
    }
    projection.at += lap * edges
    previous = atM
  }
}

function cut(line: Position[], from: Projection, to: Projection): Position[] {
  if (from.at > to.at) return cut(line, to, from).reverse()
  const edges = line.length - 1
  const path = [from.point]
  for (let i = Math.floor(from.at) + 1; i < to.at; i++) path.push(line[((i % edges) + edges) % edges])
  path.push(to.point)
  return path
}

type LineMatch = Pick<SnapCandidate, 'deviationM' | 'points' | 'fromM' | 'toM' | 'lengthM' | 'partial' | 'startConnector' | 'endConnector'>

interface FixedEnds { start: boolean; end: boolean }

function matchLine(geometry: LineString, source: Sample[], coordinates: Position[], tolerance: number, keepRemainder: boolean, fixed: FixedEnds, search: LineSearch) {
  const line = geometry.coordinates
  const { projections, breaks } = search.project(source, line)
  const ring = ringDistances(line)
  if (ring) unwrapRing(projections, ring)
  let best: { result: LineMatch; fromAt: number; toAt: number; meanDeviationM: number } | null = null
  let first = 0
  while (first < source.length) {
    if (!projections[first] || projections[first]!.distance > tolerance) { first++; continue }
    let last = first
    while (projections[last + 1] && projections[last + 1]!.distance <= tolerance && !breaks?.has(last + 1)) last++
    const nextRun = last + 1
    // За концом тропы несколько соседних отсчётов могут попадать в одну проекцию.
    // Граница совпадения проходит у ближайшего к дороге отсчёта.
    if (!keepRemainder && first > 0) {
      while (first < last && projections[first]!.at === projections[first + 1]!.at &&
        projections[first + 1]!.distance <= projections[first]!.distance) first++
    }
    if (!keepRemainder && nextRun < source.length) {
      while (last > first && projections[last]!.at === projections[last - 1]!.at &&
        projections[last - 1]!.distance <= projections[last]!.distance) last--
    }
    const start = source[first], end = source[last]
    const span = end.meters - start.meters
    if (span > 0) {
      const path = cut(line, projections[first]!, projections[last]!)
      const roadLength = polylineLengthM(path)
      const partial = first !== 0 || last !== source.length - 1
      // Один перекрёсток не означает, что маршрут идёт по пересекающей дороге.
      if (roadLength >= span * 0.65 && roadLength <= span * 1.5 && (!partial || span >= 2 * tolerance)) {
        const original = [start.point, ...coordinates.slice(start.edge, end.edge), end.point]
        let deviation = 0
        for (let i = first; i <= last; i++) deviation = Math.max(deviation, projections[i]!.distance)
        // Проверяем и обратное направление: изгиб дороги может выходить из коридора.
        const toOriginal = search.finder(original)
        for (const sample of samples(path, Math.max(3, tolerance / 2))) {
          deviation = Math.max(deviation, toOriginal(sample.point).distance)
          if (deviation > tolerance) break
        }
        if (deviation <= tolerance && (!best || span > best.result.toM - best.result.fromM)) {
          const anchoredStart = first === 0 && fixed.start
          const anchoredEnd = last === source.length - 1 && fixed.end
          // Координаты одной и той же точки после проекции могут различаться округлением.
          const startConnector = anchoredStart && projections[first]!.distance > 0.05
          const endConnector = anchoredEnd && projections[last]!.distance > 0.05
          if (anchoredStart && !startConnector) path[0] = start.point
          if (anchoredEnd && !endConnector) path[path.length - 1] = end.point
          const aligned = keepRemainder
            ? [...coordinates.slice(0, start.edge), start.point, ...path, end.point, ...coordinates.slice(end.edge)]
            : path
          const points = aligned.filter((p, i, all) =>
            i === 0 || p[0] !== all[i - 1][0] || p[1] !== all[i - 1][1])
          const connectorLength = (startConnector ? polylineLengthM([start.point, points[0]]) : 0) +
            (endConnector ? polylineLengthM([points.at(-1)!, end.point]) : 0)
          const lengthM = polylineLengthM(points) + connectorLength + (keepRemainder ? 0 : source[source.length - 1].meters - span)
          // Среднее по длине участка: наибольшее отклонение частичной пары всегда близко к допуску.
          let weighted = 0
          for (let i = first + 1; i <= last; i++) {
            weighted += (projections[i - 1]!.distance + projections[i]!.distance) / 2 * (source[i].meters - source[i - 1].meters)
          }
          best = {
            fromAt: projections[first]!.at, toAt: projections[last]!.at, meanDeviationM: weighted / span,
            result: { points, deviationM: deviation, fromM: start.meters, toM: end.meters, partial, lengthM,
              ...(startConnector && { startConnector: true }), ...(endConnector && { endConnector: true }) }
          }
        }
      }
    }
    first = nextRun
  }
  return best
}

export function getSnapSegment(segmentId: number): Segment {
  const segment = getSegment(segmentId)
  if (!segment) throw new Error('Участок не найден')
  const route = getRoute(segment.routeId)
  if (!route || route.isArchive || route.doNotSnap || segment.doNotSnap) throw new Error('Для участка привязка отключена')
  return segment
}

export function findSnap(segmentId: number, osmId?: string): SnapCandidate[] {
  const segment = getSnapSegment(segmentId)
  const tolerance = getSettings().snapToleranceM
  const details = getRouteDetails(segment.routeId)
  const lockedSegments = new Set(details.variants.filter(v => v.status === 'archived' || (v.status === 'approved' && !v.segmentIds.includes(segmentId))).flatMap(v => v.segmentIds))
  const lockedNodes = snappedNodeIds(details.segments, segment.id)
  for (const s of details.segments) {
    if (s.doNotSnap || lockedSegments.has(s.id)) {
      lockedNodes.add(s.startNodeId)
      lockedNodes.add(s.endNodeId)
    }
  }
  const loop = segment.startNodeId === segment.endNodeId
  const { bounds, match, matchWithRange, samplePoints } = lineMatcher(segment.geometry, tolerance, false, {
    start: loop || lockedNodes.has(segment.startNodeId), end: loop || lockedNodes.has(segment.endNodeId)
  })
  const ways = listOsmWaysInBounds(bounds)
  const candidates = new Map<string, SnapCandidate>()
  for (const way of ways) {
    const result = match(way.geometry)
    if (result) candidates.set(way.osmId, { ...result, osmId: way.osmId, name: way.tags.name || `OSM · ${way.osmId}`,
      surface: way.surface, wayGeometry: way.geometry })
  }
  function addChain({ geometry, pieces }: ReturnType<typeof connectedWayChains>[number]) {
    const hit = matchWithRange(geometry)
    if (!hit) return false
    const { fromAt, toAt, result } = hit
    const low = Math.min(fromAt, toAt), high = Math.max(fromAt, toAt)
    const edges = geometry.coordinates.length - 1
    // При переходе через стык кольца диапазон включает части с двух его сторон.
    const used: typeof pieces = []
    for (let lap = Math.floor(low / edges); lap < Math.ceil(high / edges); lap++) {
      const offset = lap * edges
      used.push(...pieces.filter(piece => piece.from + offset < high && piece.to + offset > low))
    }
    if (used.length < 2) return false
    const wayGeometry: LineString = { type: 'LineString', coordinates: used.flatMap((piece, i) =>
      geometry.coordinates.slice(piece.from + (i ? 1 : 0), piece.to + 1)) }
    const reverse = fromAt > toAt
    if (reverse) used.reverse()
    let index = 0
    const parts: NonNullable<SnapCandidate['parts']> = []
    for (const [pieceIndex, piece] of used.entries()) {
      if (pieceIndex === used.length - 1) index = result.points.length - 1
      else {
        const boundary = geometry.coordinates[reverse ? piece.from : piece.to]
        index++
        while (index < result.points.length) {
          const point = result.points[index]
          if (point[0] === boundary[0] && point[1] === boundary[1]) break
          index++
        }
      }
      if (index >= result.points.length) break
      parts.push({ osmId: piece.way.osmId, surface: piece.way.surface, endIndex: index })
    }
    if (parts.length !== used.length) return false
    const previous = candidates.get(parts[0].osmId)
    if (previous) {
      const longer = result.partial && previous.partial && result.toM - result.fromM > previous.toM - previous.fromM + 1e-6
      if (!longer && compareMatches(previous, result) < 0) return false
    }
    for (const part of parts) {
      if (candidates.get(part.osmId)?.partial) candidates.delete(part.osmId)
    }
    const first = used[0].way
    candidates.set(first.osmId, { ...result, parts, osmId: first.osmId, name: first.tags.name || `OSM · ${first.osmId}`,
      surface: first.surface, wayGeometry })
    return !result.partial
  }
  for (const chain of connectedWayChains(ways)) addChain(chain)
  for (const chain of tracedWayChains(ways, segment.geometry.coordinates, tolerance, samplePoints)) {
    if (addChain(chain)) break
  }
  const best = [...candidates.values()]
    .map(c => c.startConnector || c.endConnector ? { ...c, partial: true } : c)
    .sort((a, b) => a.deviationM - b.deviationM || compareMatches(a, b) || a.osmId.localeCompare(b.osmId))
    .slice(0, 3)
  const selected = osmId === undefined ? best : best.filter(c => c.osmId === osmId)
  return selected.map(candidate => snapPreview(segment, candidate, details.segments))
}

export function compareMatches(a: LineMatch, b: LineMatch): number {
  return Number(a.partial) - Number(b.partial) || a.deviationM - b.deviationM || (b.toM - b.fromM) - (a.toM - a.fromM)
}

export function lineMatcher(geometry: LineString, tolerance: number, keepRemainder = false, fixed: FixedEnds = { start: false, end: false },
  createSearch: (tolerance: number, scale: number) => LineSearch = fullSearch) {
  const box = bboxOf(geometry)
  const scale = Math.max(1, METERS_PER_DEGREE * Math.cos((box.minLat + box.maxLat) / 2 * Math.PI / 180))
  const bounds = { minLat: box.minLat - tolerance / METERS_PER_DEGREE, maxLat: box.maxLat + tolerance / METERS_PER_DEGREE,
    minLng: box.minLng - tolerance / scale, maxLng: box.maxLng + tolerance / scale }
  const search = createSearch(tolerance, scale)
  let source: Sample[] | undefined
  const samplePoints = () => source ??= samples(geometry.coordinates, Math.max(3, tolerance / 2))
  function matchWithRange(target: LineString) {
    return matchLine(target, samplePoints(), geometry.coordinates, tolerance, keepRemainder, fixed, search)
  }
  return { bounds, matchWithRange, samplePoints, match: (target: LineString) => matchWithRange(target)?.result ?? null }
}

function splitPosition(segment: Segment, meters: number) {
  const coords = segment.geometry.coordinates
  let before = 0
  for (let i = 1; i < coords.length; i++) {
    const length = polylineLengthM([coords[i - 1], coords[i]])
    if (length && before + length + 1e-7 >= meters) {
      const point = between(coords[i - 1], coords[i], Math.min(1, (meters - before) / length))
      return { index: i, point }
    }
    before += length
  }
  throw new Error('Граница совпадения вне участка')
}

function splitAt(segment: Segment, owners: Variant[], meters: number): Segment {
  const { index, point } = splitPosition(segment, meters)
  return splitSegment(segment, owners, index, point).tail
}

function snapPreview(segment: Segment, candidate: SnapCandidate, segments: Segment[]): SnapCandidate {
  const lines: LineString[] = []
  const add = (coordinates: Position[]) => { lines.push({ type: 'LineString', coordinates }) }
  const coords = segment.geometry.coordinates
  const first = candidate.points[0], last = candidate.points.at(-1)!
  const moved = new Map<number, Position>()
  const move = (id: number, old: Position, next: Position) => {
    if (old[0] !== next[0] || old[1] !== next[1]) moved.set(id, next)
  }
  if (candidate.fromM > 0) {
    const { index } = splitPosition(segment, candidate.fromM)
    add([...coords.slice(0, index), first])
  } else if (candidate.startConnector) add([coords[0], first])
  else move(segment.startNodeId, coords[0], first)
  if (candidate.toM < polylineLengthM(coords) - 1e-6) {
    const { index, point } = splitPosition(segment, candidate.toM)
    const atVertex = coords[index][0] === point[0] && coords[index][1] === point[1]
    add([last, ...coords.slice(atVertex ? index + 1 : index)])
  } else if (candidate.endConnector) add([last, coords.at(-1)!])
  else move(segment.endNodeId, coords.at(-1)!, last)
  const lengthM = lines.reduce((length, line) => length + polylineLengthM(line.coordinates), polylineLengthM(candidate.points))
  for (const s of segments) {
    if (s.id === segment.id) continue
    const geometry = movedEndsGeometry(s, moved)
    if (geometry) lines.push(geometry)
  }
  return { ...candidate, lengthM, adjacentLines: lines }
}

export function removeOsmSurfaces(segmentId: number): void {
  for (const fragment of listSurfacesBySegment(segmentId)) {
    if (fragment.source === 'osm') deleteSurface(fragment.id)
  }
}

function detachFromOsmWay(segment: Segment): Segment {
  removeOsmSurfaces(segment.id)
  return updateSegment(segment.id, { state: hadSnap(segment) ? 'snap_outdated' : 'not_snapped', osmWayId: null })!
}

/** Переносим существующие узлы вместе со всеми примыкающими концами черновых участков. */
function moveSnapEnds(segment: Segment, points: Position[]) {
  const moved = new Map<number, Position>()
  const previous = segment.geometry.coordinates
  for (const [id, index] of [[segment.startNodeId, 0], [segment.endNodeId, -1]]) {
    const from = previous.at(index)!, to = points.at(index)!
    if (from[0] !== to[0] || from[1] !== to[1]) moved.set(id, to)
  }
  if (!moved.size) return
  const neighbors = getRouteDetails(segment.routeId).segments.filter(s => s.id !== segment.id)
  writeMovedNodes(moved, neighbors, 'snap')
}

export function applySnap(original: Segment, owners: Variant[], requested: unknown) {
  const osmId = requested && typeof requested === 'object' && 'osmId' in requested ? requested.osmId : null
  const candidate = typeof osmId === 'string' ? findSnap(original.id, osmId)[0] : undefined
  if (!candidate || JSON.stringify(candidate) !== JSON.stringify(requested)) throw new Error('Предложение изменилось. Выполните поиск ещё раз')
  let segment = candidate.partial ? detachFromOsmWay(original) : original
  const originalM = polylineLengthM(original.geometry.coordinates)
  const splitEnd = candidate.toM < originalM - 1e-6
  if (splitEnd) {
    splitAt(segment, owners, candidate.toM)
    segment = getSegment(segment.id)!
  }
  if (candidate.fromM > 0) segment = splitAt(segment, owners, candidate.fromM)
  const oldLength = polylineLengthM(segment.geometry.coordinates)
  const points = [...candidate.points]
  if (candidate.startConnector) points.unshift(segment.geometry.coordinates[0])
  if (candidate.endConnector) points.push(segment.geometry.coordinates.at(-1)!)
  moveSnapEnds(segment, points)
  const length = polylineLengthM(points)
  updateSegment(segment.id, { geometry: { type: 'LineString', coordinates: points }, lengthM: length })
  resizeSurfaceIntervals(listSurfacesBySegment(segment.id), oldLength, length, 'discard')
  // Только часть между проекциями лежит на тропе. Переходы остаются свободными.
  if (candidate.endConnector) {
    splitSegment(getSegment(segment.id)!, owners, points.length - 2, points.at(-2)!)
  }
  if (candidate.startConnector) segment = splitSegment(getSegment(segment.id)!, owners, 1, points[1]).tail
  const parts = candidate.parts ?? [{ osmId: candidate.osmId, surface: candidate.surface, endIndex: candidate.points.length - 1 }]
  bindSegmentWays(segment.id, candidate.points, parts)
  return { segmentId: segment.id, snappedM: polylineLengthM(candidate.points),
    totalM: Math.max(0, originalM - oldLength) + length }
}
