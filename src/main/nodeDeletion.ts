import type { SegmentDetails } from '@shared/ipc'
import { hadSnap, isPosition, type Position } from '@shared/model'
import { nodeConnections, variantSteps } from '@shared/variantPath'
import { getRouteDetails } from './routeOverview'
import { createNode, createSegment, createSurface, createVariant, deleteNode, deleteSegment, deleteSurface,
  deleteVariant, polylineLengthM, setVariantSegments, updateSegment } from './repository'

/** Сохраняем ручную разметку только на сохранившейся части исходной линии. */
function copySurfaces(source: SegmentDetails, target: number, from: number, to: number, offset = 0, reverse = false) {
  for (const surface of source.surfaces) {
    const a = Math.max(from, surface.fromM), b = Math.min(to, surface.toM)
    if (surface.source !== 'manual' || a >= b) continue
    createSurface({ ...surface, segmentId: target, fromM: offset + (reverse ? to - b : a - from),
      toM: offset + (reverse ? to - a : b - from) })
  }
}

function trimAtNode(s: SegmentDetails, nodeId: number) {
  const points = s.geometry.coordinates
  const start = s.startNodeId === nodeId, end = s.endNodeId === nodeId
  const remaining = points.slice(start ? 1 : 0, end ? -1 : undefined)
  const from = start ? polylineLengthM(points.slice(0, 2)) : 0
  return { remaining, from, to: from + polylineLengthM(remaining), start, end }
}

export function deleteEditorNode(routeId: number, request: Record<string, unknown>): void {
  const details = getRouteDetails(routeId)
  const node = details.nodes.find(n => n.id === request.nodeId)
  if (details.route.isArchive || !node || !isPosition(request.from) ||
      node.lng !== request.from[0] || node.lat !== request.from[1]) throw new Error('Узел изменился или недоступен')
  const { segments, variants } = nodeConnections(details, node.id)
  if (!variants.some(v => v.id === request.variantId)) throw new Error('Узел отсутствует в выбранном варианте')
  if (variants.some(v => v.status !== 'draft')) throw new Error('Узел входит в утверждённый или архивный вариант')
  const byId = new Map(details.segments.map(s => [s.id, s]))
  const paths = variants.map(variant => {
    const chain = variant.segmentIds.map(id => byId.get(id)!)
    return { variant, chain, steps: variantSteps(chain) }
  })
  const crosses = (steps: ReturnType<typeof variantSteps>, i: number) =>
    i > 0 && steps[i - 1].end === node.id && steps[i].start === node.id

  // Первый созданный вариант задаёт исходную линию, в том числе если узел был его финишем. Ответвления теряют общий префикс.
  const trunk = paths[0]
  const turn = trunk?.steps.findIndex((_, i) => crosses(trunk.steps, i)) ?? -1
  const pair = turn > 0 ? trunk.chain.slice(turn - 1, turn + 1) : []
  let joinedId: number | undefined
  if (trunk && pair.length === 2 && pair.every(s => s.startNodeId !== s.endNodeId)) {
    const [left, right] = pair.map(s => trimAtNode(s, node.id))
    const reverseLeft = trunk.steps[turn - 1].reverse, reverseRight = trunk.steps[turn].reverse
    const first = reverseLeft ? left.remaining.slice().reverse() : left.remaining
    const second = reverseRight ? right.remaining.slice().reverse() : right.remaining
    const coordinates = [...first, ...second]
    const lengthM = polylineLengthM(coordinates)
    if (lengthM > 0) {
      joinedId = createSegment({ routeId, startNodeId: trunk.steps[turn - 1].start, endNodeId: trunk.steps[turn].end,
        geometry: { type: 'LineString', coordinates }, lengthM, state: pair.some(hadSnap) ? 'snap_outdated' : 'not_snapped',
        doNotSnap: pair.some(s => s.doNotSnap) }).id
      copySurfaces(pair[0], joinedId, left.from, left.to, 0, reverseLeft)
      copySurfaces(pair[1], joinedId, right.from, right.to, lengthM - (right.to - right.from), reverseRight)
    }
  }

  const remainingIds = new Set<number>()
  const touchedNodes = new Set([node.id])
  const newNode = ([lng, lat]: Position) => createNode(routeId, lat, lng).id
  const groups = paths.map(({ variant, chain, steps }) => {
    const parts: number[][] = [[]]
    for (let i = 0; i < chain.length; i++) {
      if (joinedId !== undefined && i + 1 < steps.length && crosses(steps, i + 1) &&
          pair.some(s => s.id === chain[i].id) && pair.some(s => s.id === chain[i + 1].id)) {
        parts.at(-1)!.push(joinedId)
        i++
      } else {
        if (crosses(steps, i)) parts.push([])
        parts.at(-1)!.push(chain[i].id)
      }
    }
    const keep = parts.filter(part => !(parts.length > 1 && trunk && trunk.variant.id !== variant.id &&
      part.every(id => trunk.variant.segmentIds.includes(id))))
    for (const part of keep) for (const id of part) remainingIds.add(id)
    return { variant, parts: keep }
  })
  const removed = new Set<number>()
  for (const segment of segments) {
    touchedNodes.add(segment.startNodeId)
    touchedNodes.add(segment.endNodeId)
    const { remaining, start, end, from, to } = trimAtNode(segment, node.id)
    const lengthM = polylineLengthM(remaining)
    if (!remainingIds.has(segment.id) || !lengthM) {
      deleteSegment(segment.id)
      removed.add(segment.id)
      continue
    }
    updateSegment(segment.id, { geometry: { type: 'LineString', coordinates: remaining }, lengthM,
      startNodeId: start ? newNode(remaining[0]) : segment.startNodeId,
      endNodeId: end ? newNode(remaining[remaining.length - 1]) : segment.endNodeId,
      state: hadSnap(segment) ? 'snap_outdated' : 'not_snapped', osmWayId: null })
    for (const surface of segment.surfaces) deleteSurface(surface.id)
    copySurfaces(segment, segment.id, from, to)
  }
  for (const { variant, parts } of groups) {
    const lines = parts.map(part => part.filter(id => !removed.has(id))).filter(part => part.length)
    if (!lines.length) deleteVariant(variant.id)
    lines.forEach((ids, index) => setVariantSegments(index === 0 ? variant.id : createVariant({ routeId }).id, ids))
  }
  const used = new Set(getRouteDetails(routeId).segments.flatMap(s => [s.startNodeId, s.endNodeId]))
  for (const id of touchedNodes) if (!used.has(id)) deleteNode(id)
}
