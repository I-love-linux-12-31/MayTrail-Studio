import { polylineLengthM } from '@shared/distance'
import type { Position } from '@shared/model'
import { METERS_PER_DEGREE, nearest, type LineSearch, type Projection, type Sample } from './osm/snapping'

// Проекция участка на архивный трек (поиск по соседнему году и по всему архиву,
// ФТ-10). В отличие от дороги OSM трек тянется на десятки километров и проходит
// по одному месту туда и обратно: ближайшая точка тогда перескакивает между
// проходами. Здесь рёбра разложены по клеткам (210 треков — не дольше 30 с), а
// проход выбирается так, чтобы проекция двигалась вдоль трека вместе с участком.

/** Сколько проходов трека рядом с одной точкой участка рассматривается. */
const MAX_PASSES = 8

const nowhere = (line: Position[]): Projection => ({ distance: Infinity, point: line[0], at: 0 })

/** Номера рёбер (по концу ребра), способных лежать в пределах допуска от точки. */
function edgeGrid(line: Position[], tolerance: number, scale: number): (point: Position) => readonly number[] {
  const size = Math.max(50, 2 * tolerance)
  const [originLng, originLat] = line[0]
  const toX = (lng: number): number => (lng - originLng) * scale
  const toY = (lat: number): number => (lat - originLat) * METERS_PER_DEGREE
  const cellKey = (x: number, y: number): number => x * 4194304 + y
  const cells = new Map<number, number[]>()
  for (let edge = 1; edge < line.length; edge++) {
    const ax = toX(line[edge - 1][0]), ay = toY(line[edge - 1][1])
    const dx = toX(line[edge][0]) - ax, dy = toY(line[edge][1]) - ay
    // Длинное ребро кладётся по частям, чтобы не занимать весь свой прямоугольник.
    const parts = Math.max(1, Math.ceil(Math.hypot(dx, dy) / size))
    for (let part = 0; part < parts; part++) {
      const x1 = ax + dx * part / parts, x2 = ax + dx * (part + 1) / parts
      const y1 = ay + dy * part / parts, y2 = ay + dy * (part + 1) / parts
      const right = Math.floor((Math.max(x1, x2) + tolerance) / size)
      const top = Math.floor((Math.max(y1, y2) + tolerance) / size)
      for (let x = Math.floor((Math.min(x1, x2) - tolerance) / size); x <= right; x++) {
        for (let y = Math.floor((Math.min(y1, y2) - tolerance) / size); y <= top; y++) {
          const list = cells.get(cellKey(x, y))
          if (!list) cells.set(cellKey(x, y), [edge])
          else if (list[list.length - 1] !== edge) list.push(edge)
        }
      }
    }
  }
  return ([lng, lat]) => cells.get(cellKey(Math.floor(toX(lng) / size), Math.floor(toY(lat) / size))) ?? []
}

function onEdge(point: Position, line: Position[], edge: number, scale: number): Projection {
  const hit = nearest(point, [line[edge - 1], line[edge]], scale)
  hit.at += edge - 1
  return hit
}

interface State {
  hit: Projection
  along: number
  direction: 1 | -1
  cost: number
  previous: State | null
}

const cheapest = (states: State[]): State => states.reduce((best, state) => state.cost < best.cost ? state : best)

export function archiveSearch(tolerance: number, scale: number): LineSearch {
  function finder(line: Position[]): (point: Position) => Projection {
    const edges = edgeGrid(line, tolerance, scale)
    return point => {
      let best = nowhere(line)
      for (const edge of edges(point)) {
        const hit = onEdge(point, line, edge, scale)
        if (hit.distance < best.distance) best = hit
      }
      return best
    }
  }

  function project(source: Sample[], line: Position[]) {
    const edges = edgeGrid(line, tolerance, scale)
    const meters = [0]
    for (let i = 1; i < line.length; i++) meters.push(meters[i - 1] + polylineLengthM([line[i - 1], line[i]]))
    const total = meters[meters.length - 1]
    const lastEdge = line.length - 1
    const ring = line.length >= 4 && line[0][0] === line[lastEdge][0] && line[0][1] === line[lastEdge][1]
    const along = (at: number): number => {
      const edge = Math.min(Math.floor(at), lastEdge - 1)
      return meters[edge] + (meters[edge + 1] - meters[edge]) * (at - edge)
    }
    /** Смещение вдоль трека; по кольцу — кратчайшим путём через стык. */
    const shift = (from: number, to: number): number => {
      const delta = to - from
      if (!ring || Math.abs(delta) <= total / 2) return delta
      return delta - Math.sign(delta) * total
    }

    /** По одной ближайшей точке на каждый проход трека рядом с точкой участка. */
    function passes(point: Position): { hit: Projection; along: number }[] {
      const close: { edge: number; hit: Projection }[] = []
      for (const edge of edges(point)) {
        const hit = onEdge(point, line, edge, scale)
        if (hit.distance <= tolerance) close.push({ edge, hit })
      }
      const minima = close.filter(({ edge, hit }, i) => {
        const before = close[i - 1], after = close[i + 1]
        return !(before?.edge === edge - 1 && before.hit.distance < hit.distance) &&
          !(after?.edge === edge + 1 && after.hit.distance <= hit.distance)
      })
      minima.sort((a, b) => a.hit.distance - b.hit.distance)
      const result: { hit: Projection; along: number }[] = []
      for (const { hit } of minima) {
        const position = along(hit.at)
        if (result.every(other => Math.abs(shift(other.along, position)) >= tolerance)) result.push({ hit, along: position })
        if (result.length === MAX_PASSES) break
      }
      return result
    }

    // Динамическое программирование: цена — расхождение пути по треку с путём по
    // участку плюс отклонение; разворот дороже обычного шума записи.
    const projections: (Projection | null)[] = source.map(() => null)
    let states: State[] = []
    const settle = (end: number): void => {
      if (!states.length) return
      let state: State | null = cheapest(states)
      for (let i = end - 1; state; i--, state = state.previous) projections[i] = state.hit
      states = []
    }
    for (let i = 0; i < source.length; i++) {
      const found = passes(source[i].point)
      if (!found.length) {
        settle(i)
        continue
      }
      const step = i ? source[i].meters - source[i - 1].meters : 0
      states = found.flatMap(pass => ([1, -1] as const).map(direction => {
        let previous: State | null = null
        let cost = 0
        for (const state of states) {
          const next = state.cost + Math.min(10 * tolerance, Math.abs(shift(state.along, pass.along) - direction * step)) +
            (state.direction === direction ? 0 : 2 * tolerance)
          if (!previous || next < cost) {
            previous = state
            cost = next
          }
        }
        return { ...pass, direction, previous, cost: cost + pass.hit.distance }
      }))
    }
    settle(source.length)

    // Где эталон уходит из коридора участка или участок поворачивает назад по
    // треку, совпадение делится: иначе вся пара была бы отвергнута.
    const points = source.map(sample => sample.point)
    const window = Math.max(4 * tolerance, 100)
    let low = 0, high = 0
    function leaves(i: number, from: number, to: number): boolean {
      let end = to
      if (ring && Math.abs(along(to) - along(from)) > total / 2) end += along(to) > along(from) ? -lastEdge : lastEdge
      const forward = end > from
      let nearby: Position[] | undefined
      for (let k = forward ? Math.floor(from) + 1 : Math.ceil(from) - 1; forward ? k < end : k > end; k += forward ? 1 : -1) {
        if (!nearby) {
          while (source[low].meters < source[i - 1].meters - window) low++
          while (high + 1 < source.length && source[high].meters < source[i].meters + window) high++
          nearby = points.slice(low, high + 1)
        }
        const vertex = line[((k % lastEdge) + lastEdge) % lastEdge]
        if (nearest(vertex, nearby, scale).distance > tolerance) return true
      }
      return false
    }

    const breaks = new Set<number>()
    let position = 0, origin = 0, direction = 0
    let peak = { index: 0, position: 0 }
    const restart = (index: number): void => {
      direction = 0
      origin = position
      peak = { index, position }
    }
    for (let i = 1; i < source.length; i++) {
      const from = projections[i - 1], to = projections[i]
      if (!from || !to) {
        if (to) restart(i)
        continue
      }
      position += shift(along(from.at), along(to.at))
      if (leaves(i, from.at, to.at)) {
        breaks.add(i)
        restart(i)
      } else if (!direction) {
        if (Math.abs(position - origin) > window) {
          direction = Math.sign(position - origin)
          peak = { index: i, position }
        }
      } else if ((position - peak.position) * direction >= 0) {
        peak = { index: i, position }
      } else if ((peak.position - position) * direction > window) {
        breaks.add(peak.index + 1)
        direction = -direction
        peak = { index: i, position }
      }
    }
    return { projections, breaks }
  }

  return { finder, project }
}
