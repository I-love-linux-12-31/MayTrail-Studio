import { isPosition } from '@shared/model'
import { openDatabase } from './database'
import {
  deleteSegment, deleteVariant, getRoute, getSegment, listVariantSegments, listVariantsByRoute,
  polylineLengthM, updateSegment
} from './repository'
import { recordRouteEdit } from './routeHistory'

import { applySnap, detachFromOsmWay } from './osm/snapping'
import { editSurface, resetOsmSurface } from './surfaceEditing'
import { splitSegment } from './routeTopology'

export function editRouteSegment(routeId: number, request: Record<string, unknown>) {
  return recordRouteEdit(routeId, () => {
    const route = getRoute(routeId)
    const segment = typeof request.segmentId === 'number' ? getSegment(request.segmentId) : undefined
    if (!route || route.isArchive || !segment || segment.routeId !== routeId) throw new Error('Участок недоступен для правки')
    const points = segment.geometry.coordinates.slice()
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
      if (active && listVariantSegments(active.id).length === 0) deleteVariant(active.id)
      return
    }
    if (owners.some(v => v.status !== 'draft')) throw new Error('Участок входит в утверждённый или архивный вариант')
    if (request.kind === 'resetOsmSurface') {
      resetOsmSurface(segment, request.expectedSurfaceIds)
      return
    }
    if (request.kind === 'applySnap') {
      applySnap(segment, owners, request.candidate)
      return
    }
    if (request.kind === 'doNotSnap' && typeof request.value === 'boolean') {
      updateSegment(segment.id, { doNotSnap: request.value })
      return
    }
    const index = request.index
    if (typeof index !== 'number' || !Number.isInteger(index) || index <= 0 || index >= points.length) {
      throw new Error('Выберите промежуточную точку или ребро линии')
    }
    if (request.kind === 'split' && isPosition(request.point)) {
      splitSegment(segment, owners, index, request.point)
      return
    }
    if (request.kind === 'insert' && isPosition(request.point)) {
      points.splice(index, 0, request.point)
    } else {
      if (index === points.length - 1) throw new Error('Конец участка является узлом')
      if (request.kind === 'remove') points.splice(index, 1)
      else if (request.kind === 'move' && isPosition(request.point)) points[index] = request.point
      else throw new Error('Некорректная правка точки')
    }
    const lengthM = polylineLengthM(points)
    if (!lengthM) throw new Error('Длина участка должна быть больше нуля')
    let state = segment.state
    if (request.kind === 'remove' && (state === 'snapped' || state === 'snap_outdated' || segment.osmWayId != null)) {
      state = detachFromOsmWay(segment).state
    } else if (state === 'snapped') {
      state = 'snap_outdated'
    }
    updateSegment(segment.id, {
      geometry: { type: 'LineString', coordinates: points }, lengthM, state
    })
  })
}
