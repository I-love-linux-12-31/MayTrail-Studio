import { confirmVariantEdit } from './variantEdit'
import { movableSegmentEnds, snappedNodeIds } from '@shared/variantPath'
import { archiveShiftGeometry } from '@shared/archiveShift'
import type { SegmentDetails } from '@shared/ipc'
import { hadSnap, isPosition, type LineString, type Position, type Segment } from '@shared/model'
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
  updateSegment(segment.id, { geometry, lengthM, state: hadSnap(segment) ? 'snap_outdated' : 'not_snapped', osmWayId: null })
  for (const surface of segment.surfaces) {
    if (surface.source === 'osm') deleteSurface(surface.id)
    else if (segment.lengthM && lengthM !== segment.lengthM) {
      const ratio = lengthM / segment.lengthM
      updateSurface(surface.id, { fromM: surface.fromM * ratio, toM: surface.toM * ratio })
    }
  }
}

export function movedEndsGeometry(segment: Segment, moved: ReadonlyMap<number, Position>): LineString | undefined {
  const start = moved.get(segment.startNodeId), end = moved.get(segment.endNodeId)
  if (!start && !end) return
  const coords = segment.geometry.coordinates.slice()
  if (start) coords[0] = start
  if (end) coords[coords.length - 1] = end
  return { type: 'LineString', coordinates: coords.filter((p, i) => !i || p[0] !== coords[i - 1][0] || p[1] !== coords[i - 1][1]) }
}

/** Узел и все примыкающие концы получают одну и ту же координату. */
export function writeMovedNodes(moved: Map<number, Position>, segments: SegmentDetails[], operation: 'moveNode' | 'snap'): void {
  for (const segment of segments) {
    const geometry = movedEndsGeometry(segment, moved)
    if (!geometry) continue
    if (operation === 'snap' && (segment.state === 'snapped' || segment.doNotSnap)) throw new Error('Узел соседнего участка закреплён')
    writeMovedGeometry(segment, geometry)
  }
  for (const [id, point] of moved) writeNodePosition(id, point)
}

export function shiftEditorSegment(routeId: number, segmentId: number, offset: unknown, confirmedId?: unknown): void {
  if (!Array.isArray(offset) || offset.length !== 2 || !offset.every(Number.isFinite)) throw new Error('Некорректный сдвиг')
  const delta: Position = [offset[0], offset[1]]
  if (!delta[0] && !delta[1]) return
  const details = getRouteDetails(routeId)
  const segment = details.segments.find(s => s.id === segmentId)
  const pinned = snappedNodeIds(details.segments)
  if (!segment || !movableSegmentEnds(segment, pinned)) throw new Error('Участок закреплён привязкой к тропе')
  const { nodeOffsets, geometries } = archiveShiftGeometry(details, [{ segmentId, offset: delta }], pinned)
  confirmVariantEdit(details.variants.filter(v => v.segmentIds.some(id => geometries.has(id))), confirmedId)
  for (const segment of details.segments) {
    const geometry = geometries.get(segment.id)
    if (geometry) writeMovedGeometry(segment, geometry)
  }
  for (const node of details.nodes) {
    if (nodeOffsets.has(node.id)) writeNodePosition(node.id, [node.lng + delta[0], node.lat + delta[1]])
  }
}
