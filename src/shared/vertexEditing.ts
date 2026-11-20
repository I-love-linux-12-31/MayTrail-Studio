import { polylineLengthM } from './distance'
import { isPosition, type Segment } from './model'

type VertexChange = Pick<Segment, 'geometry' | 'state'> & { lengthM: number; osmWayId?: null }

export function isSegmentEdgeIndex(index: unknown, pointCount: number): index is number {
  return typeof index === 'number' && Number.isInteger(index) && index > 0 && index < pointCount
}

/** Применяется и к черновику архива, и к команде редактора, полученной через IPC. */
export function applyVertexEdit(segment: Segment, edit: { kind?: unknown; index?: unknown; point?: unknown }): VertexChange | { error: string } {
  const { index, kind, point } = edit
  const points = segment.geometry.coordinates.slice()
  if (!isSegmentEdgeIndex(index, points.length)) return { error: 'Выберите промежуточную точку или ребро линии' }
  if (kind !== 'insert' && index === points.length - 1) return { error: 'Конец участка является узлом' }

  if (kind === 'remove') points.splice(index, 1)
  else if (kind === 'insert' && isPosition(point)) points.splice(index, 0, point)
  else if (kind === 'move' && isPosition(point)) points[index] = point
  else return { error: 'Некорректная правка точки' }

  const lengthM = polylineLengthM(points)
  if (!lengthM) return { error: 'Длина участка должна быть больше нуля' }
  const geometry = { type: 'LineString' as const, coordinates: points }
  if (kind === 'remove' && (segment.state === 'snapped' || segment.state === 'snap_outdated' || segment.osmWayId !== null)) {
    return { geometry, lengthM, state: 'not_snapped', osmWayId: null }
  }
  return { geometry, lengthM, state: segment.state === 'snapped' ? 'snap_outdated' : segment.state }
}
