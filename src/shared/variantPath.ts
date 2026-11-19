import type { RouteDetails } from './ipc'
import type { LineString, Segment } from './model'

type Ends = Pick<Segment, 'startNodeId' | 'endNodeId'>

function reversedAt(segments: readonly Ends[], index: number, previous?: number): boolean {
  const { startNodeId, endNodeId } = segments[index]
  if (startNodeId === previous || startNodeId === endNodeId) return false
  if (endNodeId === previous) return true
  const next = segments[index + 1]
  if (!next) return false
  const connects = (id: number) => next.startNodeId === id || next.endNodeId === id
  return connects(startNodeId) && !connects(endNodeId)
}

/** Порядок узлов по ходу варианта. Общий участок может проходиться в обратную сторону. */
export function variantNodeIds(segments: readonly Ends[]): number[] {
  const ids: number[] = []
  segments.forEach((segment, index) => {
    const reverse = reversedAt(segments, index, ids[ids.length - 1])
    if (!index) ids.push(reverse ? segment.endNodeId : segment.startNodeId)
    ids.push(reverse ? segment.startNodeId : segment.endNodeId)
  })
  return ids
}

/** Разрыв в цепочке участков означает отдельную линию в том же треке. */
export function variantLines(segments: readonly Segment[]): LineString[] {
  const lines: LineString[] = []
  let previous: number | undefined
  segments.forEach((segment, index) => {
    const reverse = reversedAt(segments, index, previous)
    const start = reverse ? segment.endNodeId : segment.startNodeId
    if (start !== previous) lines.push({ type: 'LineString', coordinates: [] })
    const coordinates = lines[lines.length - 1].coordinates
    const points = segment.geometry.coordinates
    for (let i = 0; i < points.length; i++) {
      const point = points[reverse ? points.length - 1 - i : i]
      const last = coordinates[coordinates.length - 1]
      if (!last || last[0] !== point[0] || last[1] !== point[1]) coordinates.push(point)
    }
    previous = reverse ? segment.startNodeId : segment.endNodeId
  })
  return lines.filter(line => line.coordinates.length >= 2)
}

export function nodeConnections(details: RouteDetails, nodeId: number) {
  const segments = details.segments.filter(s => s.startNodeId === nodeId || s.endNodeId === nodeId)
  const segmentIds = new Set(segments.map(s => s.id))
  const variants = details.variants.filter(v => v.segmentIds.some(id => segmentIds.has(id)))
  return { segments, segmentIds, variants }
}
