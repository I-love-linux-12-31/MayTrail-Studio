import type { OsmWayPart, Position, Surface } from '@shared/model'
import { createSurface, listSurfacesBySegment, polylineLengthM, updateSegment } from '../repository'

interface SurfaceEnd { toM: number; surface: Surface }

/** Ручное покрытие имеет приоритет на всём своём интервале, в том числе поперёк стыка троп. */
export function fillOsmSurfaces(segmentId: number, ends: SurfaceEnd[]): void {
  const manual = listSurfacesBySegment(segmentId).filter(s => s.source === 'manual')
  let index = 0, from = 0
  for (let i = 0; i < ends.length; i++) {
    const { surface, toM } = ends[i]
    if (ends[i + 1]?.surface === surface) continue
    while (index < manual.length && manual[index].fromM < toM) {
      const range = manual[index]
      if (from < range.fromM) createSurface({ segmentId, source: 'osm', surface, fromM: from, toM: range.fromM })
      from = Math.max(from, range.toM)
      if (range.toM > toM) break
      index++
    }
    if (from < toM) createSurface({ segmentId, source: 'osm', surface, fromM: from, toM })
    from = Math.max(from, toM)
  }
}

export function bindSegmentWays(segmentId: number, points: Position[],
  parts: { osmId: string; surface: Surface; endIndex: number }[]): void {
  const ends: SurfaceEnd[] = []
  let index = 1, length = 0
  for (const part of parts) {
    for (; index <= part.endIndex; index++) length += polylineLengthM([points[index - 1], points[index]])
    ends.push({ surface: part.surface, toM: length })
  }
  const bindings = parts.map((part, i) => ({ osmId: part.osmId, endFraction: ends[i].toM / length }))
  updateSegment(segmentId, { state: 'snapped', osmWayId: parts[0].osmId, osmWayParts: bindings.length > 1 ? bindings : [] })
  fillOsmSurfaces(segmentId, ends)
}

/** При ручном разрезе обе половины получают привязки в своём направлении геометрии. */
export function sliceBindings(parts: OsmWayPart[], from: number, to: number): OsmWayPart[] {
  const result: OsmWayPart[] = []
  let start = 0
  for (const { osmId, endFraction } of parts) {
    const end = Math.min(to, endFraction)
    if (end - Math.max(from, start) > 1e-12) result.push({ osmId, endFraction: (end - from) / (to - from) })
    start = endFraction
  }
  if (result.length) result[result.length - 1].endFraction = 1
  return result
}
