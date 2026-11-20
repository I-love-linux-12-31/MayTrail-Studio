import { archiveShiftGeometry } from '@shared/archiveShift'
import type { SegmentDetails } from '@shared/ipc'
import { isPosition, type LineString, type Position } from '@shared/model'
import { openDatabase } from './database'
import { getRouteDetails } from './routeOverview'
import { deleteSurface, polylineLengthM, updateSegment, updateSurface } from './repository'

export function writeNodePosition(id: number, point: Position): void {
  openDatabase().prepare('UPDATE node SET lng = ?, lat = ? WHERE id = ?').run(...point, id)
}

/** Геометрию, ручное покрытие и сброс привязки записывает одна операция истории. */
export function writeMovedGeometry(segment: SegmentDetails, geometry: LineString): void {
  if (!geometry.coordinates.every(isPosition)) throw new Error('Участок выходит за границы карты')
  const lengthM = polylineLengthM(geometry.coordinates)
  if (!lengthM) throw new Error('Длина участка должна быть больше нуля')
  updateSegment(segment.id, { geometry, lengthM, state: 'not_snapped', osmWayId: null })
  for (const surface of segment.surfaces) {
    if (surface.source === 'osm') deleteSurface(surface.id)
    else if (segment.lengthM && lengthM !== segment.lengthM) {
      const ratio = lengthM / segment.lengthM
      updateSurface(surface.id, { fromM: surface.fromM * ratio, toM: surface.toM * ratio })
    }
  }
}

export function shiftEditorSegment(routeId: number, segmentId: number, offset: unknown): void {
  if (!Array.isArray(offset) || offset.length !== 2 || !offset.every(Number.isFinite)) throw new Error('Некорректный сдвиг')
  const delta: Position = [offset[0], offset[1]]
  if (!delta[0] && !delta[1]) return
  const details = getRouteDetails(routeId)
  const { nodeOffsets, geometries } = archiveShiftGeometry(details, [{ segmentId, offset: delta }])
  if (details.variants.some(v => v.status !== 'draft' && v.segmentIds.some(id => geometries.has(id)))) {
    throw new Error('Связанный участок входит в утверждённый или архивный вариант')
  }
  for (const segment of details.segments) {
    const geometry = geometries.get(segment.id)
    if (geometry) writeMovedGeometry(segment, geometry)
  }
  for (const node of details.nodes) {
    if (nodeOffsets.has(node.id)) writeNodePosition(node.id, [node.lng + delta[0], node.lat + delta[1]])
  }
}
