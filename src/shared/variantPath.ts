import type { RouteDetails } from './ipc'
import type { Segment } from './model'

/** Порядок узлов по ходу варианта. Общий участок может проходиться в обратную сторону. */
export function variantNodeIds(segments: readonly Pick<Segment, 'startNodeId' | 'endNodeId'>[]): number[] {
  const ids: number[] = []
  for (const segment of segments) {
    const previous = ids[ids.length - 1]
    if (previous === undefined) ids.push(segment.startNodeId)
    ids.push(previous === segment.endNodeId ? segment.startNodeId : segment.endNodeId)
  }
  return ids
}

export function nodeConnections(details: RouteDetails, nodeId: number) {
  const segments = details.segments.filter(s => s.startNodeId === nodeId || s.endNodeId === nodeId)
  const segmentIds = new Set(segments.map(s => s.id))
  const variants = details.variants.filter(v => v.segmentIds.some(id => segmentIds.has(id)))
  return { segments, segmentIds, variants }
}
