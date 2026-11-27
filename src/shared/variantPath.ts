import type { RouteDetails } from './ipc'
import type { LineString, Segment } from './model'

type Ends = Pick<Segment, 'id' | 'startNodeId' | 'endNodeId'>

function reversedAt(segments: readonly Ends[], index: number, previous: number | undefined, fallback: boolean): boolean {
  const { startNodeId, endNodeId } = segments[index]
  if (startNodeId === endNodeId) return fallback
  if (startNodeId === previous) return false
  if (endNodeId === previous) return true
  const next = segments[index + 1]
  if (!next) return fallback
  const connects = (id: number) => next.startNodeId === id || next.endNodeId === id
  const startConnects = connects(startNodeId), endConnects = connects(endNodeId)
  return startConnects === endConnects ? fallback : startConnects
}

/** Обе границы каждого участка в направлении обхода, в том числе после разрыва. */
export function variantSteps(segments: readonly Ends[], reversedIds: readonly number[] = []) {
  const reversed = new Set(reversedIds)
  let previous: number | undefined
  return segments.map((segment, index) => {
    const reverse = reversedAt(segments, index, previous, reversed.has(segment.id))
    const start = reverse ? segment.endNodeId : segment.startNodeId
    const end = reverse ? segment.startNodeId : segment.endNodeId
    const beginsPart = start !== previous
    previous = end
    return { start, end, reverse, beginsPart }
  })
}

/** Разрыв в цепочке участков означает отдельную линию в том же треке. */
export function variantLines(segments: readonly Segment[], reversedIds: readonly number[] = []): LineString[] {
  const lines: LineString[] = []
  const steps = variantSteps(segments, reversedIds)
  segments.forEach((segment, index) => {
    const { reverse, beginsPart } = steps[index]
    if (beginsPart) lines.push({ type: 'LineString', coordinates: [] })
    const coordinates = lines[lines.length - 1].coordinates
    const points = segment.geometry.coordinates
    for (let i = 0; i < points.length; i++) {
      const point = points[reverse ? points.length - 1 - i : i]
      const last = coordinates[coordinates.length - 1]
      if (i || beginsPart || !last || last[0] !== point[0] || last[1] !== point[1]) coordinates.push(point)
    }
  })
  return lines.filter(line => line.coordinates.length >= 2)
}

export function nodeConnections(details: RouteDetails, nodeId: number) {
  const segments = details.segments.filter(s => s.startNodeId === nodeId || s.endNodeId === nodeId)
  const segmentIds = new Set(segments.map(s => s.id))
  const variants = details.variants.filter(v => v.segmentIds.some(id => segmentIds.has(id)))
  return { segments, segmentIds, variants }
}

/** Действующая привязка удерживает оба узла, в том числе в соседнем или скрытом варианте. */
export function snappedNodeIds(segments: readonly Segment[], exceptSegmentId?: number): Set<number> {
  const nodes = new Set<number>()
  for (const segment of segments) {
    if (segment.state !== 'snapped' || segment.id === exceptSegmentId) continue
    nodes.add(segment.startNodeId)
    nodes.add(segment.endNodeId)
  }
  return nodes
}

export function movableSegmentEnds(segment: Segment, pinned: ReadonlySet<number>): number[] | null {
  const ends = [segment.startNodeId, segment.endNodeId].filter(id => !pinned.has(id))
  return ends.length || segment.geometry.coordinates.length > 2 ? ends : null
}
