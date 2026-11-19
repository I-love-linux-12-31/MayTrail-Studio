import type { RouteDetails } from './ipc'
import type { LineString, Position, Segment } from './model'

/** null — переместить весь трек. В истории хранится суммарный сдвиг каждой цели. */
export interface ArchiveShift {
  segmentId: number | null
  offset: Position
}

const zero: Position = [0, 0]

export function shiftDifference(current: ArchiveShift[], saved: ArchiveShift[]): ArchiveShift[] {
  const offsets = new Map(current.map(s => [s.segmentId, s.offset]))
  for (const { segmentId, offset } of saved) {
    const [x, y] = offsets.get(segmentId) ?? zero
    offsets.set(segmentId, [x - offset[0], y - offset[1]])
  }
  return Array.from(offsets, ([segmentId, offset]) => ({ segmentId, offset }))
    .filter(s => s.offset[0] || s.offset[1])
}

export function shiftedLine(segment: Segment, start: Position, middle: Position, end: Position): LineString {
  const points = segment.geometry.coordinates
  return { type: 'LineString', coordinates: points.map(([lng, lat], i) => {
    const delta = i === 0 ? start : i === points.length - 1 ? end : middle
    return [lng + delta[0], lat + delta[1]]
  }) }
}

export function archiveShiftGeometry(details: RouteDetails, shifts: ArchiveShift[]) {
  const offsets = new Map(shifts.map(s => [s.segmentId, s.offset]))
  const all = offsets.get(null) ?? zero
  const nodeOffsets = new Map<number, Position>()
  if (all[0] || all[1]) {
    for (const node of details.nodes) nodeOffsets.set(node.id, all)
  }
  for (const s of details.segments) {
    const delta = offsets.get(s.id)
    if (!delta) continue
    for (const id of new Set([s.startNodeId, s.endNodeId])) {
      const [x, y] = nodeOffsets.get(id) ?? zero
      nodeOffsets.set(id, [x + delta[0], y + delta[1]])
    }
  }
  const geometries = new Map<number, LineString>()
  for (const s of details.segments) {
    const local = offsets.get(s.id) ?? zero
    const middle: Position = [all[0] + local[0], all[1] + local[1]]
    const start = nodeOffsets.get(s.startNodeId) ?? zero
    const end = nodeOffsets.get(s.endNodeId) ?? zero
    if (start.some(Boolean) || end.some(Boolean) || middle.some(Boolean)) {
      geometries.set(s.id, shiftedLine(s, start, middle, end))
    }
  }
  return { nodeOffsets, geometries }
}
