import type { Node, Position, Segment, Variant, VariantSegment } from '@shared/model'
import { isPosition } from '@shared/model'
import { nodeConnections, variantSteps } from '@shared/variantPath'
import { sliceBindings } from './osm/segmentBindings'
import { writeMovedNodes } from './routeMovement'
import { getRouteDetails } from './routeOverview'
import {
  createNode, createSegment, createSurface, createVariant, deleteVariant, deleteSurface, getSegment,
  listSurfacesBySegment, listVariantSegments, polylineLengthM, setVariantSegments, updateSegment, updateVariant
} from './repository'

function same(a: Position, b: Position): boolean {
  return a[0] === b[0] && a[1] === b[1]
}

export function saveVariantParts(variant: Variant, parts: number[][]): void {
  if (!parts.length) deleteVariant(variant.id)
  parts.forEach((ids, index) => {
    const id = index === 0 ? variant.id : createVariant({ routeId: variant.routeId }).id
    setVariantSegments(id, ids)
  })
}

/** Пропущенная позиция остаётся после удаления участка. Разрывы исходного GPX имеют последовательные позиции. */
export function partsAfterDeletion(links: VariantSegment[]): number[][] {
  if (!links.length) return []
  const ids = links.map(link => link.segmentId)
  if (!links.some((link, i) => i > 0 && link.position > links[i - 1].position + 1)) return [ids]
  const segments = ids.map(id => getSegment(id)!)
  const steps = variantSteps(segments)
  const parts: number[][] = [[]]
  links.forEach((link, i) => {
    if (i && steps[i].beginsPart && link.position > links[i - 1].position + 1) parts.push([])
    parts.at(-1)!.push(link.segmentId)
  })
  // У кольцевого трека после разреза две стороны по-прежнему соединены через прежний старт.
  if (parts.length > 1 && steps[0].start === steps.at(-1)!.end) {
    parts[0] = [...parts.pop()!, ...parts[0]]
  }
  return parts
}

export function splitSegment(segment: Segment, owners: Variant[], index: number, point: Position) {
  const points = segment.geometry.coordinates
  const left = points.slice(0, index)
  const right = points.slice(index)
  if (!same(left[left.length - 1], point)) left.push(point)
  if (!same(right[0], point)) right.unshift(point)
  const leftM = polylineLengthM(left)
  const rightM = polylineLengthM(right)
  if (!leftM || !rightM) throw new Error('Выберите точку внутри участка')

  const paths = owners.map(v => {
    const ids = listVariantSegments(v.id).map(link => link.segmentId)
    const i = ids.indexOf(segment.id)
    const nodes = variantSteps(ids.map(id => getSegment(id)!))
    return { variantId: v.id, ids, i, reversed: nodes[i].reverse }
  })
  const node = createNode(segment.routeId, point[1], point[0])
  const fraction = leftM / (leftM + rightM)
  const leftParts = segment.osmWayParts && sliceBindings(segment.osmWayParts, 0, fraction)
  const rightParts = segment.osmWayParts && sliceBindings(segment.osmWayParts, fraction, 1)
  updateSegment(segment.id, { osmWayParts: leftParts, endNodeId: node.id, geometry: { type: 'LineString', coordinates: left }, lengthM: leftM })
  const tail = createSegment({
    routeId: segment.routeId, startNodeId: node.id, endNodeId: segment.endNodeId,
    geometry: { type: 'LineString', coordinates: right }, lengthM: rightM, state: segment.state, osmWayId: segment.osmWayId, osmWayParts: rightParts, doNotSnap: segment.doNotSnap
  })
  for (const surface of listSurfacesBySegment(segment.id)) {
    if (surface.toM <= leftM) continue
    deleteSurface(surface.id)
    if (surface.fromM < leftM) createSurface({ ...surface, toM: leftM })
    createSurface({ ...surface, segmentId: tail.id, fromM: Math.max(0, surface.fromM - leftM), toM: surface.toM - leftM })
  }
  for (const path of paths) {
    path.ids.splice(path.i, 1, ...(path.reversed ? [tail.id, segment.id] : [segment.id, tail.id]))
    setVariantSegments(path.variantId, path.ids)
  }
  return { node, tail }
}

/** Ответвление наследует ссылки на участки исходного варианта вплоть до выбранного узла. */
export function branchPrefix(routeId: number, anchor: unknown, start: Position): { variantId: number; node: Node; prefix: number[]; extendVariantId?: number; prepend?: boolean } {
  const details = getRouteDetails(routeId)
  if (!anchor || typeof anchor !== 'object') throw new Error('Не выбран узел ответвления')
  const { variantId, nodeId, index } = anchor as Record<string, unknown>
  const variant = details.variants.find(v => v.id === variantId)
  if (!variant) throw new Error('Не найден исходный вариант')
  const extend = 'extend' in anchor && anchor.extend === true
  if (extend && (variant.status !== 'draft' || 'segmentId' in anchor)) throw new Error('Продолжить можно только черновик с одного из его концов')
  if ('segmentId' in anchor) {
    const { segmentId, edgeIndex, expected } = anchor as Record<string, unknown>
    const segment = details.segments.find(s => s.id === segmentId)
    const position = segment ? variant.segmentIds.indexOf(segment.id) : -1
    if (!segment || position < 0 || JSON.stringify(segment.geometry.coordinates) !== JSON.stringify(expected)) {
      throw new Error('Исходный участок изменился')
    }
    if (typeof edgeIndex !== 'number' || !Number.isInteger(edgeIndex) || edgeIndex < 1 || edgeIndex >= segment.geometry.coordinates.length) {
      throw new Error('Выберите точку внутри участка')
    }
    const owners = details.variants.filter(v => v.segmentIds.includes(segment.id))
    if (owners.some(v => v.status !== 'draft')) throw new Error('Участок входит в утверждённый или архивный вариант')
    const { node } = splitSegment(segment, owners, edgeIndex, start)
    const prefix = listVariantSegments(variant.id).slice(0, position + 1).map(link => link.segmentId)
    return { variantId: variant.id, node, prefix }
  }
  const node = details.nodes.find(n => n.id === nodeId)
  if (!node || typeof index !== 'number' || !Number.isInteger(index)) throw new Error('Не найден узел варианта')
  const segments = new Map(details.segments.map(s => [s.id, s]))
  const ids = variantSteps(variant.segmentIds.map(id => segments.get(id)!))
  if ((ids[index]?.start !== node.id && ids[index - 1]?.end !== node.id) || !same(start, [node.lng, node.lat])) throw new Error('Узел ответвления изменился')
  if (extend) {
    if (index === 0 && ids[0]?.start === node.id) return { variantId: variant.id, node, prefix: variant.segmentIds, extendVariantId: variant.id, prepend: true }
    if (index !== ids.length || ids.at(-1)?.end !== node.id) throw new Error('Финиш варианта изменился')
    return { variantId: variant.id, node, prefix: variant.segmentIds, extendVariantId: variant.id }
  }
  return { variantId: variant.id, node, prefix: variant.segmentIds.slice(0, index) }
}

export function moveEditorNode(routeId: number, req: Record<string, unknown>): void {
  const details = getRouteDetails(routeId)
  const node = details.nodes.find(n => n.id === req.nodeId)
  if (!node || details.route.isArchive || !isPosition(req.from) || !isPosition(req.to)) throw new Error('Узел недоступен')
  if (!same(req.from, [node.lng, node.lat])) throw new Error('Положение узла изменилось')
  const { segments, variants } = nodeConnections(details, node.id)
  if (variants.some(v => v.status === 'archived')) throw new Error('Узел входит в архивный вариант')
  const approved = variants.find(v => v.status === 'approved')
  if (req.confirmedVariantId !== approved?.id) {
    throw new Error('Проверьте утверждённый вариант и подтвердите сдвиг узла')
  }
  if (approved) updateVariant(approved.id, { status: 'draft' })
  if (same(req.from, req.to)) return
  writeMovedNodes(new Map([[node.id, req.to]]), segments, 'moveNode')
}
