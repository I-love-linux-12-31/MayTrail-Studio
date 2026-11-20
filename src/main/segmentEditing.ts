import { isPosition } from '@shared/model'
import { applyVertexEdit, isSegmentEdgeIndex } from '@shared/vertexEditing'
import { openDatabase } from './database'
import {
  deleteSegment, getRoute, getSegment, listVariantSegments, listVariantsByRoute,
  updateSegment
} from './repository'
import { recordRouteEdit } from './routeHistory'

import { applySnap, removeOsmSurfaces } from './osm/snapping'
import { editSurface, resetOsmSurface } from './surfaceEditing'
import { shiftEditorSegment } from './routeMovement'
import { partsAfterDeletion, saveVariantParts, splitSegment } from './routeTopology'

export function editRouteSegment(routeId: number, request: Record<string, unknown>) {
  let snapResult: ReturnType<typeof applySnap> | undefined
  const details = recordRouteEdit(routeId, () => {
    const route = getRoute(routeId)
    const segment = typeof request.segmentId === 'number' ? getSegment(request.segmentId) : undefined
    if (!route || route.isArchive || !segment || segment.routeId !== routeId) throw new Error('Участок недоступен для правки')
    const points = segment.geometry.coordinates
    if (JSON.stringify(points) !== JSON.stringify(request.expected)) throw new Error('Геометрия уже изменилась. Откройте маршрут заново')
    const owners = listVariantsByRoute(routeId).filter(v => listVariantSegments(v.id).some(link => link.segmentId === segment.id))
    const active = owners.find(v => v.id === request.variantId)
    if (owners.length && !active) throw new Error('Участок отсутствует в выбранном варианте')

    if (request.kind === 'surface') {
      editSurface(segment, owners, active, request)
      return
    }
    if (request.kind === 'deleteSegment') {
      if (active && active.status !== 'draft') throw new Error('Редактировать можно только черновик')
      const db = openDatabase()
      if (active && owners.length > 1) {
        db.prepare('DELETE FROM variant_segment WHERE variant_id = ? AND segment_id = ?').run(active.id, segment.id)
      } else {
        deleteSegment(segment.id)
        db.prepare(`DELETE FROM node WHERE id IN (?, ?) AND route_id = ? AND NOT EXISTS
          (SELECT 1 FROM segment WHERE start_node_id = node.id OR end_node_id = node.id)`).run(segment.startNodeId, segment.endNodeId, routeId)
      }
      if (active) saveVariantParts(active, partsAfterDeletion(listVariantSegments(active.id)))
      return
    }
    if (owners.some(v => v.status !== 'draft')) throw new Error('Участок входит в утверждённый или архивный вариант')
    if (request.kind === 'shift') {
      shiftEditorSegment(routeId, segment.id, request.offset)
      return
    }
    if (request.kind === 'resetOsmSurface') {
      resetOsmSurface(segment, request.expectedSurfaceIds)
      return
    }
    if (request.kind === 'applySnap') {
      snapResult = applySnap(segment, owners, request.candidate)
      return
    }
    if (request.kind === 'doNotSnap' && typeof request.value === 'boolean') {
      updateSegment(segment.id, { doNotSnap: request.value })
      return
    }
    if (request.kind === 'split') {
      if (!isSegmentEdgeIndex(request.index, points.length)) throw new Error('Выберите промежуточную точку или ребро линии')
      if (!isPosition(request.point)) throw new Error('Некорректная правка точки')
      splitSegment(segment, owners, request.index, request.point)
      return
    }
    const change = applyVertexEdit(segment, request)
    if ('error' in change) throw new Error(change.error)
    if (change.osmWayId === null) removeOsmSurfaces(segment.id)
    updateSegment(segment.id, change)
  })
  return { ...details, snapResult }
}
