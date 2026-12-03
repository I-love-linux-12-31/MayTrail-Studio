import { confirmVariantEdit } from './variantEdit'
import { createHash } from 'node:crypto'
import type { NodeDeletionPreview, SegmentDetails } from '@shared/ipc'
import { hadSnap, isPosition, type Position } from '@shared/model'
import { projectOnEdge } from '@shared/magneticLine'
import { nodeConnections, variantSteps } from '@shared/variantPath'
import { saveVariantParts } from './routeTopology'
import { getRouteDetails } from './routeOverview'
import { createNode, createSegment, createSurface, deleteNode, deleteSegment, deleteSurface,
  polylineLengthM, updateSegment, type SegmentInput } from './repository'

/** Сохраняем ручную разметку только на сохранившейся части исходной линии. */
function copySurfaces(source: SegmentDetails, target: number, from: number, to: number, offset = 0, reverse = false, scale = 1) {
  for (const surface of source.surfaces) {
    const a = Math.max(from, surface.fromM), b = Math.min(to, surface.toM)
    if (surface.source !== 'manual' || a >= b) continue
    createSurface({ ...surface, segmentId: target, fromM: (offset + (reverse ? to - b : a - from)) * scale,
      toM: (offset + (reverse ? to - a : b - from)) * scale })
  }
}

function trimAtNode(s: SegmentDetails, nodeId: number) {
  const points = s.geometry.coordinates
  const start = s.startNodeId === nodeId, end = s.endNodeId === nodeId
  const remaining = points.slice(start ? 1 : 0, end ? -1 : undefined)
  const from = start ? polylineLengthM(points.slice(0, 2)) : 0
  return { remaining, from, to: from + polylineLengthM(remaining), start, end }
}

const JOINED = Symbol('joined segment')

interface JoinedSegment {
  input: SegmentInput
  surfaceScale: number
  surfaces: { source: SegmentDetails; from: number; to: number; offset: number; reverse: boolean }[]
}

function planDeletion(routeId: number, request: Record<string, unknown>) {
  const details = getRouteDetails(routeId)
  const node = details.nodes.find(n => n.id === request.nodeId)
  if (details.route.isArchive || !node || !isPosition(request.from) ||
      node.lng !== request.from[0] || node.lat !== request.from[1]) throw new Error('Узел изменился или недоступен')
  const { segments, variants } = nodeConnections(details, node.id)
  if (!variants.some(v => v.id === request.variantId)) throw new Error('Узел отсутствует в выбранном варианте')
  if (variants.some(v => v.status === 'archived')) throw new Error('Узел входит в архивный вариант')
  const byId = new Map(details.segments.map(s => [s.id, s]))
  const paths = variants.map(variant => {
    const chain = variant.segmentIds.map(id => byId.get(id)!)
    return { variant, chain, steps: variantSteps(chain, variant.reversedSegmentIds) }
  })
  const crosses = (steps: ReturnType<typeof variantSteps>, i: number) =>
    i > 0 && steps[i - 1].end === node.id && steps[i].start === node.id

  // Первый созданный вариант задаёт исходную линию, в том числе если узел был его финишем. Ответвления теряют общий префикс.
  const trunk = paths[0]
  const turn = trunk?.steps.findIndex((_, i) => crosses(trunk.steps, i)) ?? -1
  const pair = turn > 0 ? trunk.chain.slice(turn - 1, turn + 1) : []
  let joined: JoinedSegment | undefined
  if (trunk && pair.length === 2 && pair.every(s => s.startNodeId !== s.endNodeId)) {
    const [left, right] = pair.map(s => trimAtNode(s, node.id))
    const reverseLeft = trunk.steps[turn - 1].reverse, reverseRight = trunk.steps[turn].reverse
    const first = reverseLeft ? left.remaining.slice().reverse() : left.remaining
    const second = reverseRight ? right.remaining.slice().reverse() : right.remaining
    const coordinates = [...first, ...second]
    const lengthM = polylineLengthM(coordinates)
    if (lengthM > 0) {
      // На прямой удаление промежуточного узла сохраняет обе исходные части дороги.
      const straight = projectOnEdge([node.lng, node.lat], first[first.length - 1], second[0]).distance < 1e-6
      const leftRange = straight ? { from: 0, to: polylineLengthM(pair[0].geometry.coordinates) } : left
      const rightRange = straight ? { from: 0, to: polylineLengthM(pair[1].geometry.coordinates) } : right
      const rightOffset = straight ? leftRange.to : lengthM - (rightRange.to - rightRange.from)
      joined = { input: { routeId, startNodeId: trunk.steps[turn - 1].start, endNodeId: trunk.steps[turn].end,
        geometry: { type: 'LineString', coordinates }, lengthM, state: pair.some(hadSnap) ? 'snap_outdated' : 'not_snapped',
        doNotSnap: pair.some(s => s.doNotSnap) },
        surfaceScale: straight ? lengthM / (leftRange.to + rightRange.to) : 1,
        surfaces: [
          { source: pair[0], from: leftRange.from, to: leftRange.to, offset: 0, reverse: reverseLeft },
          { source: pair[1], from: rightRange.from, to: rightRange.to, offset: rightOffset, reverse: reverseRight }
        ] }
    }
  }

  const remainingIds = new Set<number>()
  const groups = paths.map(({ variant, chain, steps }) => {
    const parts: (number | typeof JOINED)[][] = [[]]
    let reverseJoin = false
    for (let i = 0; i < chain.length; i++) {
      if (joined && i + 1 < steps.length && crosses(steps, i + 1) &&
          pair.some(s => s.id === chain[i].id) && pair.some(s => s.id === chain[i + 1].id)) {
        reverseJoin = steps[i].start !== joined.input.startNodeId
        parts.at(-1)!.push(JOINED)
        i++
      } else {
        if (crosses(steps, i)) parts.push([])
        parts.at(-1)!.push(chain[i].id)
      }
    }
    const keep = parts.filter(part => !(parts.length > 1 && trunk && trunk.variant.id !== variant.id &&
      part.every(id => id !== JOINED && trunk.variant.segmentIds.includes(id))))
    for (const part of keep) for (const id of part) if (id !== JOINED) remainingIds.add(id)
    return { variant, parts: keep, reverseJoin }
  })
  const changes = segments.map(segment => {
    const trimmed = trimAtNode(segment, node.id)
    const lengthM = polylineLengthM(trimmed.remaining)
    return { segment, ...trimmed, lengthM, remove: !remainingIds.has(segment.id) || !lengthM }
  })
  const version = createHash('sha256').update(JSON.stringify([segments, paths.map(p => [p.variant, p.steps])])).digest('hex')
  return { node, joined, groups, changes, version }
}

export function previewNodeDeletion(routeId: number, request: Record<string, unknown>): NodeDeletionPreview {
  const { joined, changes, version } = planDeletion(routeId, request)
  const after = changes.filter(c => !c.remove).map(c => ({ type: 'LineString' as const, coordinates: c.remaining }))
  if (joined) after.push(joined.input.geometry)
  return { before: changes.map(c => c.segment.geometry), after, version }
}

export function deleteEditorNode(routeId: number, request: Record<string, unknown>): void {
  const { node, joined, groups, changes, version } = planDeletion(routeId, request)
  if (request.version !== undefined && request.version !== version) throw new Error('Маршрут изменился. Откройте предпросмотр заново.')
  confirmVariantEdit(groups.map(g => g.variant), request.confirmedVariantId)
  const joinedId = joined && createSegment(joined.input).id
  if (joined && joinedId !== undefined) {
    for (const { source, from, to, offset, reverse } of joined.surfaces) copySurfaces(source, joinedId, from, to, offset, reverse, joined.surfaceScale)
  }
  const touchedNodes = new Set([node.id])
  const newNode = ([lng, lat]: Position) => createNode(routeId, lat, lng).id
  const removed = new Set<number>()
  for (const { segment, remaining, start, end, from, to, lengthM, remove } of changes) {
    touchedNodes.add(segment.startNodeId)
    touchedNodes.add(segment.endNodeId)
    if (remove) {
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
  for (const { variant, parts, reverseJoin } of groups) {
    const lines = parts.map(part => part.map(id => id === JOINED ? joinedId! : id).filter(id => !removed.has(id))).filter(part => part.length)
    const reversed = [...variant.reversedSegmentIds]
    if (reverseJoin && joinedId !== undefined) reversed.push(joinedId)
    saveVariantParts(variant, lines, reversed)
  }
  const used = new Set(getRouteDetails(routeId).segments.flatMap(s => [s.startNodeId, s.endNodeId]))
  for (const id of touchedNodes) if (!used.has(id)) deleteNode(id)
}
