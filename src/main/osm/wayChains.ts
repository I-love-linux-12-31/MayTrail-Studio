import { drawingNetwork } from '@shared/magneticLine'
import { polylineLengthM } from '@shared/distance'
import type { OsmWay, Position } from '@shared/model'

/** Собирает продолжения одной дороги по общим концам. На развилке цепочка заканчивается. */
export function connectedWayChains(ways: OsmWay[]) {
  const endpoints = new Map<string, OsmWay[]>()
  const key = (w: OsmWay, p: Position) => JSON.stringify([p, w.tags.highway, w.tags.name, w.tags.layer, w.tags.bridge, w.tags.tunnel])
  for (const way of ways) {
    const coords = way.geometry.coordinates
    for (const point of [coords[0], coords[coords.length - 1]]) {
      const k = key(way, point)
      const adjacent = endpoints.get(k)
      if (adjacent) adjacent.push(way)
      else endpoints.set(k, [way])
    }
  }
  const visited = new Set<string>()
  function follow(way: OsmWay, connection: Position) {
    const result = []
    for (;;) {
      const adjacent = endpoints.get(key(way, connection))!
      if (adjacent.length !== 2) break
      const next = adjacent.find(w => !visited.has(w.osmId))
      if (!next) break
      visited.add(next.osmId)
      const coords = next.geometry.coordinates
      const reverse = coords[0][0] !== connection[0] || coords[0][1] !== connection[1]
      result.push({ way: next, reverse })
      way = next
      connection = reverse ? coords[0] : coords[coords.length - 1]
    }
    return result
  }
  const chains = []
  for (const way of ways) {
    if (visited.has(way.osmId)) continue
    visited.add(way.osmId)
    const points = way.geometry.coordinates
    const left = follow(way, points[0]).reverse().map(piece => ({ ...piece, reverse: !piece.reverse }))
    const right = follow(way, points[points.length - 1])
    if (!left.length && !right.length) continue
    const coordinates: Position[] = []
    const pieces = [...left, { way, reverse: false }, ...right].map(({ way, reverse }) => {
      const from = Math.max(0, coordinates.length - 1)
      const coords = way.geometry.coordinates
      for (let i = coordinates.length ? 1 : 0; i < coords.length; i++) {
        coordinates.push(coords[reverse ? coords.length - 1 - i : i])
      }
      return { way, from, to: coordinates.length - 1 }
    })
    chains.push({ geometry: { type: 'LineString' as const, coordinates }, pieces })
  }
  return chains
}

// Сначала проверяем кратчайший путь. Если он срезает поворот, вызывающий
// код запросит второй путь, проходящий через вершины нарисованного участка.
export function* tracedWayChains(ways: OsmWay[], points: Position[], tolerance: number, samples: () => { point: Position; edge: number }[]) {
  if (points.length < 2 || ways.length < 2) return
  const network = drawingNetwork(ways.map(w => ({ osmId: w.osmId, coordinates: w.geometry.coordinates })))
  const byId = new Map(ways.map(w => [w.osmId, w]))
  function trace(anchors: Position[], lengthAlongRoute?: number) {
    const start = network.nearest(anchors[0], tolerance)
    if (!start) return
    const coordinates = [start.point]
    const pieces: { way: OsmWay; from: number; to: number }[] = []
    let previous = start
    for (let i = 1; i < anchors.length; i++) {
      const next = network.nearest(anchors[i], tolerance)
      if (!next) return
      const length = lengthAlongRoute ?? polylineLengthM([anchors[i - 1], anchors[i]])
      const steps = previous.edge === next.edge ? [next] :
        network.pathsFrom(previous, length * 1.5 + 2 * tolerance)(next)
      if (!steps) return
      for (const { point, edge } of steps) {
        const tail = coordinates[coordinates.length - 1]
        if (!edge || (tail[0] === point[0] && tail[1] === point[1])) continue
        const from = coordinates.length - 1
        coordinates.push(point)
        const piece = pieces[pieces.length - 1]
        if (piece?.way.osmId === edge.osmId) piece.to = from + 1
        else pieces.push({ way: byId.get(edge.osmId)!, from, to: from + 1 })
      }
      previous = next
    }
    if (pieces.length > 1) return { geometry: { type: 'LineString' as const, coordinates }, pieces }
  }

  function* paths(anchors: Position[]) {
    const direct = trace([anchors[0], anchors[anchors.length - 1]], polylineLengthM(anchors))
    if (direct) yield direct
    if (anchors.length > 2) {
      const throughTurns = trace(anchors)
      if (throughTurns) yield throughTurns
    }
  }

  yield* paths(points)
  // Для выхода с тропы и возвращения проверяем непрерывные части коридора по отдельности.
  const source = samples()
  let first = 0
  while (first < source.length) {
    if (!network.nearest(source[first].point, tolerance)) { first++; continue }
    let last = first
    while (last + 1 < source.length && network.nearest(source[last + 1].point, tolerance)) last++
    if (last > first && (first > 0 || last < source.length - 1)) {
      const anchors = [source[first].point, ...points.slice(source[first].edge, source[last].edge), source[last].point]
      yield* paths(anchors)
    }
    first = last + 1
  }
}
