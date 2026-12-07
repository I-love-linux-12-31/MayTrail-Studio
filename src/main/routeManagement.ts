import { confirmVariantEdit } from './variantEdit'
import { variantLines } from '@shared/variantPath'
import { openDatabase } from './database'
import { getRouteDetails } from './routeOverview'
import {
  approveVariant, listVariantsByRoute, polylineLengthM, createNode, createSegment, createSurface, createVariant, deleteRoute, deleteSegment, deleteVariant,
  getRoute, getVariant, listVariantSegments, reversedSegmentIds, setRouteAligned, setVariantSegments, updateRoute, updateVariant
} from './repository'

function readName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Введите название')
  return value.trim()
}

export function copyRouteContents(sourceId: unknown, routeId: number): void {
  if (typeof sourceId !== 'number') throw new Error('Выберите исходный маршрут')
  const source = getRouteDetails(sourceId)
  if (source.route.isArchive) throw new Error('Выберите маршрут в работе')
  const nodes = new Map(source.nodes.map(node => [node.id, createNode(routeId, node.lat, node.lng).id]))
  const segments = new Map<number, number>()
  for (const segment of source.segments) {
    const copy = createSegment({
      ...segment, routeId, startNodeId: nodes.get(segment.startNodeId)!, endNodeId: nodes.get(segment.endNodeId)!
    })
    segments.set(segment.id, copy.id)
    for (const surface of segment.surfaces) createSurface({ ...surface, segmentId: copy.id })
  }
  for (const variant of source.variants) {
    const copy = createVariant({ routeId, name: variant.name })
    setVariantSegments(copy.id, variant.segmentIds.map(id => segments.get(id)!), variant.reversedSegmentIds.map(id => segments.get(id)!))
  }
}

export function startFromArchive(sourceId: unknown, routeId: number): void {
  if (typeof sourceId !== 'number') throw new Error('Выберите архивный трек')
  const source = getRouteDetails(sourceId)
  if (!source.route.isArchive) throw new Error('Выберите трек из архива')
  const variant = source.variants.find(v => v.status === 'approved') ?? source.variants[0]
  const segments = new Map(source.segments.map(s => [s.id, s]))
  const lines = variantLines(variant ? variant.segmentIds.map(id => segments.get(id)!) : source.segments, variant?.reversedSegmentIds)
  if (!lines.length) throw new Error('У архивного трека нет линии')
  const copy = createVariant({ routeId })
  setVariantSegments(copy.id, lines.map(geometry => {
    const first = geometry.coordinates[0]
    const last = geometry.coordinates[geometry.coordinates.length - 1]
    return createSegment({ routeId, startNodeId: createNode(routeId, first[1], first[0]).id,
      endNodeId: createNode(routeId, last[1], last[0]).id, geometry,
      lengthM: polylineLengthM(geometry.coordinates) }).id
  }))
}

export function manageRoute(routeId: number, req: Record<string, unknown>): void {
  if (!getRoute(routeId)) throw new Error('Маршрут не найден')
  switch (req.kind) {
    case 'doNotSnap':
      if (typeof req.value !== 'boolean' || getRoute(routeId)?.isArchive) throw new Error('Откройте рабочий маршрут')
      updateRoute(routeId, { doNotSnap: req.value })
      return
    case 'year': {
      const year = req.year
      if (!getRoute(routeId)?.isArchive || typeof year !== 'number' || !Number.isInteger(year) || year < 1900 || year > 2100) {
        throw new Error('Для архивного трека укажите год от 1900 до 2100')
      }
      updateRoute(routeId, { year })
      return
    }
    case 'aligned':
      if (typeof req.value !== 'boolean' || !getRoute(routeId)?.isArchive) throw new Error('Отметка «выровнен» доступна только архивному треку')
      setRouteAligned(routeId, req.value)
      return
    case 'rename': updateRoute(routeId, { name: readName(req.name) }); return
    case 'archive': updateRoute(routeId, { isArchive: true }); return
    case 'delete': deleteRoute(routeId); return
    default: throw new Error('Неизвестное действие с маршрутом')
  }
}

export function manageVariant(routeId: number, req: Record<string, unknown>): void {
  const variant = typeof req.variantId === 'number' ? getVariant(req.variantId) : null
  if (!variant || variant.routeId !== routeId || getRoute(routeId)?.isArchive) throw new Error('Вариант недоступен')
  const id = variant.id
  switch (req.kind) {
    case 'approve': {
      if (variant.status !== 'draft') throw new Error('Утвердить можно только черновик')
      const previous = listVariantsByRoute(routeId).find(v => v.status === 'approved')
      if ((previous?.id ?? null) !== req.previousId) throw new Error('Утверждённый вариант изменился. Откройте маршрут заново')
      approveVariant(routeId, id)
      return
    }
    case 'rename': {
      const name = readName(req.name)
      if (variant.name === name) return
      if (variant.status !== 'archived') confirmVariantEdit([variant], req.confirmedVariantId)
      updateVariant(id, { name })
      return
    }
    case 'duplicate': {
      const copy = createVariant({ routeId, name: variant.name ? `${variant.name} (копия)` : null })
      const links = listVariantSegments(id)
      setVariantSegments(copy.id, links.map(link => link.segmentId), reversedSegmentIds(links))
      return
    }
    case 'archive':
      if (variant.status === 'approved') throw new Error('Утверждённый вариант нельзя архивировать')
      updateVariant(id, { status: 'archived' })
      return
    case 'delete': {
      if (variant.status === 'approved') throw new Error('Утверждённый вариант нельзя удалить')
      const details = getRouteDetails(routeId)
      const own = new Set(listVariantSegments(id).map(link => link.segmentId))
      const other = new Set(details.variants.filter(v => v.id !== id).flatMap(v => v.segmentIds))
      deleteVariant(id)
      const touched = new Set<number>()
      for (const s of details.segments) {
        if (own.has(s.id) && !other.has(s.id)) {
          deleteSegment(s.id)
          touched.add(s.startNodeId)
          touched.add(s.endNodeId)
        }
      }
      const prune = openDatabase().prepare(`DELETE FROM node WHERE id = ? AND NOT EXISTS
        (SELECT 1 FROM segment WHERE start_node_id = node.id OR end_node_id = node.id)`)
      for (const nodeId of touched) prune.run(nodeId)
      return
    }
    default: throw new Error('Неизвестное действие с вариантом')
  }
}
