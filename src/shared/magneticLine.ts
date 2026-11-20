import type { Position } from './model'
import { polylineLengthM } from './distance'

export interface WayEdge { osmId: string; index: number }
export interface DrawingStep { point: Position; edge: WayEdge | null }
export interface DrawingWay { osmId: string; coordinates: Position[] }
interface Edge extends WayEdge { a: Position; b: Position; length: number }
interface Visit { cost: number; step: DrawingStep; previous?: string }
interface Hit { edge: Edge; point: Position; t: number }

export function projectOnEdge(p: Position, a: Position, b: Position) {
  const scale = Math.cos(p[1] * Math.PI / 180)
  const x = (b[0] - a[0]) * scale, y = b[1] - a[1]
  const dot = (p[0] - a[0]) * scale * x + (p[1] - a[1]) * y
  const t = Math.min(1, Math.max(0, dot / (x * x + y * y || 1)))
  const point: Position = t === 0 ? a : t === 1 ? b : [a[0] + t * (b[0] - a[0]), a[1] + t * y]
  const distance = Math.hypot((p[0] - point[0]) * scale, p[1] - point[1]) * 111195
  return { point, t, distance }
}

/** Граф загруженных линий соединяется только в общих вершинах OSM. */
export function drawingNetwork(ways: DrawingWay[]) {
  const edges: Edge[] = []
  const neighbors = new Map<string, Edge[]>()
  for (const way of ways) for (let i = 1; i < way.coordinates.length; i++) {
    const a = way.coordinates[i - 1], b = way.coordinates[i]
    if (String(a) === String(b)) continue
    const edge = { a, b, length: polylineLengthM([a, b]), osmId: way.osmId, index: i }
    edges.push(edge)
    for (const key of [String(a), String(b)]) {
      const list = neighbors.get(key)
      if (list) list.push(edge)
      else neighbors.set(key, [edge])
    }
  }
  function nearest(cursor: Position, tolerance: number): Hit | undefined {
    let hit: Hit | undefined
    for (const edge of edges) {
      const { point, t, distance } = projectOnEdge(cursor, edge.a, edge.b)
      if (distance <= tolerance && (!hit || distance < tolerance)) {
        tolerance = distance
        hit = { point, edge, t }
      }
    }
    return hit
  }

  // Один расчёт от последней подтверждённой точки для всех последующих движений мыши.
  function pathsFrom(start: Hit, maxDistance = Infinity) {
    const visited = new Map<string, Visit>()
    const queue: Position[] = []
    const relax = (point: Position, edge: Edge, cost: number, previous?: string) => {
      const key = String(point)
      if (cost > maxDistance || (visited.get(key)?.cost ?? Infinity) <= cost) return
      visited.set(key, { cost, step: { point, edge }, previous })
      queue.push(point)
    }
    relax(start.edge.a, start.edge, start.t * start.edge.length)
    relax(start.edge.b, start.edge, (1 - start.t) * start.edge.length)
    for (let i = 0; i < queue.length; i++) {
      const key = String(queue[i]), cost = visited.get(key)!.cost
      for (const edge of neighbors.get(key) ?? []) {
        const other = String(edge.a) === key ? edge.b : edge.a
        relax(other, edge, cost + edge.length, key)
      }
    }
    return (end: Hit): DrawingStep[] | null => {
      const final = { point: end.point, edge: end.edge }
      if (end.edge === start.edge) return [final]
      const a = String(end.edge.a), b = String(end.edge.b)
      const viaA = (visited.get(a)?.cost ?? Infinity) + end.t * end.edge.length
      const viaB = (visited.get(b)?.cost ?? Infinity) + (1 - end.t) * end.edge.length
      if (!Number.isFinite(Math.min(viaA, viaB))) return null
      let key: string | undefined = viaA <= viaB ? a : b
      const path: DrawingStep[] = [final]
      while (key !== undefined) {
        const node: Visit = visited.get(key)!
        path.push(node.step)
        key = node.previous
      }
      return path.reverse()
    }
  }
  return { nearest, pathsFrom }
}
