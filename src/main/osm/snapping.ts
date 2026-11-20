import type { LineString, Position, Segment, Variant } from '@shared/model'
import type { SnapCandidate } from '@shared/osm'
import { bboxOf, createSurface, deleteSurface, getRoute, getSegment, getSettings, listOsmWaysInBounds,
  listSurfacesBySegment, polylineLengthM, updateSegment, updateSurface } from '../repository'
import { splitSegment } from '../routeTopology'

interface Sample {
  point: Position
  meters: number
  edge: number
}
interface Projection {
  point: Position
  at: number
  distance: number
}

const METERS_PER_DEGREE = 111195

function between(a: Position, b: Position, t: number): Position {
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
function nearest(p: Position, line: Position[], scale: number): Projection {
  let best: Projection = { distance: Infinity, point: line[0], at: 0 }
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i]
    const x = (b[0] - a[0]) * scale, y = (b[1] - a[1]) * METERS_PER_DEGREE
    const dx = (p[0] - a[0]) * scale, dy = (p[1] - a[1]) * METERS_PER_DEGREE
    const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (x * x + y * y || 1)))
    const distance = Math.hypot(dx - x * t, dy - y * t)
    if (distance < best.distance) best = { distance, at: i - 1 + t, point: between(a, b, t) }
  }
  return best
}
function cut(line: Position[], from: Projection, to: Projection): Position[] {
  if (from.at > to.at) return cut(line, to, from).reverse()
  return [from.point, ...line.slice(Math.floor(from.at) + 1, Math.ceil(to.at)), to.point]
}

type LineMatch = Pick<SnapCandidate, 'deviationM' | 'points' | 'fromM' | 'toM' | 'lengthM' | 'partial'>

function matchLine(geometry: LineString, source: Sample[], coordinates: Position[], tolerance: number, scale: number, keepRemainder: boolean): LineMatch | null {
  const line = geometry.coordinates
  const box = bboxOf(geometry)
  const projections = source.map(({point: [x, y]}) =>
    x < box.minLng - tolerance / scale || x > box.maxLng + tolerance / scale ||
    y < box.minLat - tolerance / METERS_PER_DEGREE || y > box.maxLat + tolerance / METERS_PER_DEGREE
      ? null : nearest([x, y], line, scale))
  let best: LineMatch | null = null
  let first = 0
  while (first < source.length) {
    if (!projections[first] || projections[first]!.distance > tolerance) { first++; continue }
    let last = first
    while (projections[last + 1] && projections[last + 1]!.distance <= tolerance) last++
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
        for (const sample of samples(path, Math.max(3, tolerance / 2))) {
          deviation = Math.max(deviation, nearest(sample.point, original, scale).distance)
          if (deviation > tolerance) break
        }
        if (deviation <= tolerance && (!best || span > best.toM - best.fromM)) {
          const aligned = keepRemainder
            ? [...coordinates.slice(0, start.edge), start.point, ...path, end.point, ...coordinates.slice(end.edge)]
            : [start.point, ...path, end.point]
          const points = aligned.filter((p, i, all) =>
            i === 0 || p[0] !== all[i - 1][0] || p[1] !== all[i - 1][1])
          best = { points, deviationM: deviation, fromM: start.meters, toM: end.meters, partial,
            lengthM: keepRemainder ? polylineLengthM(points) : source[source.length - 1].meters - span + polylineLengthM(points) }
        }
      }
    }
    first = last + 1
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
  const { bounds, match } = lineMatcher(segment.geometry, tolerance)
  const ways = listOsmWaysInBounds(bounds)
  return ways.flatMap(way => {
    if (osmId !== undefined && osmId !== way.osmId) return []
    const result = match(way.geometry)
    return result ? [{ ...result, osmId: way.osmId, name: way.tags.name || `OSM · ${way.osmId}`, surface: way.surface, wayGeometry: way.geometry }] : []
  }).sort(compareMatches)
}

export function compareMatches(a: LineMatch, b: LineMatch): number {
  return Number(a.partial) - Number(b.partial) || a.deviationM - b.deviationM || (b.toM - b.fromM) - (a.toM - a.fromM)
}

export function lineMatcher(geometry: LineString, tolerance: number, keepRemainder = false) {
  const box = bboxOf(geometry)
  const scale = Math.max(1, METERS_PER_DEGREE * Math.cos((box.minLat + box.maxLat) / 2 * Math.PI / 180))
  const bounds = { minLat: box.minLat - tolerance / METERS_PER_DEGREE, maxLat: box.maxLat + tolerance / METERS_PER_DEGREE,
    minLng: box.minLng - tolerance / scale, maxLng: box.maxLng + tolerance / scale }
  let source: Sample[] | undefined
  function match(target: LineString) {
    source ??= samples(geometry.coordinates, Math.max(3, tolerance / 2))
    return matchLine(target, source, geometry.coordinates, tolerance, scale, keepRemainder)
  }
  return { bounds, match }
}

function splitAt(segment: Segment, owners: Variant[], meters: number): Segment {
  const coords = segment.geometry.coordinates
  let before = 0
  for (let i = 1; i < coords.length; i++) {
    const length = polylineLengthM([coords[i - 1], coords[i]])
    if (length && before + length + 1e-7 >= meters) {
      const point = between(coords[i - 1], coords[i], Math.min(1, (meters - before) / length))
      return splitSegment(segment, owners, i, point).tail
    }
    before += length
  }
  throw new Error('Граница совпадения вне участка')
}

export function removeOsmSurfaces(segmentId: number): void {
  for (const fragment of listSurfacesBySegment(segmentId)) {
    if (fragment.source === 'osm') deleteSurface(fragment.id)
  }
}

function detachFromOsmWay(segment: Segment): Segment {
  removeOsmSurfaces(segment.id)
  return updateSegment(segment.id, { state: 'not_snapped', osmWayId: null })!
}

export function applySnap(original: Segment, owners: Variant[], requested: unknown): void {
  const osmId = requested && typeof requested === 'object' && 'osmId' in requested ? requested.osmId : null
  const candidate = typeof osmId === 'string' ? findSnap(original.id, osmId)[0] : undefined
  if (!candidate || JSON.stringify(candidate) !== JSON.stringify(requested)) throw new Error('Предложение изменилось. Выполните поиск ещё раз')
  let segment = candidate.partial ? detachFromOsmWay(original) : original
  if (candidate.toM < polylineLengthM(original.geometry.coordinates) - 1e-6) {
    splitAt(segment, owners, candidate.toM)
    segment = getSegment(segment.id)!
  }
  if (candidate.fromM > 0) segment = splitAt(segment, owners, candidate.fromM)
  const oldLength = polylineLengthM(segment.geometry.coordinates)
  const points = candidate.points.slice()
  points[0] = segment.geometry.coordinates[0]
  points[points.length - 1] = segment.geometry.coordinates.at(-1)!
  const length = polylineLengthM(points)
  updateSegment(segment.id, { geometry: { type: 'LineString', coordinates: points }, lengthM: length, state: 'snapped', osmWayId: candidate.osmId })
  // Ручные интервалы сохраняют свою долю длины. OSM заполняет только промежутки.
  let cursor = 0
  for (const f of listSurfacesBySegment(segment.id).sort((a, b) => a.fromM - b.fromM)) {
    if (f.source === 'osm') {
      deleteSurface(f.id)
      continue
    }
    const from = Math.max(0, Math.min(length, f.fromM / oldLength * length))
    const to = Math.max(from, Math.min(length, f.toM / oldLength * length))
    if (to <= from) {
      deleteSurface(f.id)
      continue
    }
    updateSurface(f.id, { fromM: from, toM: to })
    if (cursor < from) createSurface({ segmentId: segment.id, fromM: cursor, toM: from, source: 'osm', surface: candidate.surface })
    cursor = Math.max(cursor, to)
  }
  if (cursor < length) createSurface({ segmentId: segment.id, fromM: cursor, toM: length, source: 'osm', surface: candidate.surface })
}
