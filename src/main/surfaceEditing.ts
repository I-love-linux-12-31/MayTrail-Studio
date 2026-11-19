import { SURFACES, type Segment, type Variant } from '@shared/model'
import { segmentLengthM } from './routeOverview'
import { variantSteps } from '@shared/variantPath'
import {
  createSurface, deleteSurface, getOsmSurface, getSegment, listSurfacesBySegment, listVariantSegments, updateVariant
} from './repository'

/** Интервал в интерфейсе отсчитывается от начала участка по ходу выбранного варианта. */
export function editSurface(segment: Segment, owners: Variant[], active: Variant | undefined, req: Record<string, unknown>): void {
  const surface = SURFACES.find(value => value === req.surface)
  if (!surface) throw new Error('Выберите тип покрытия')
  if (owners.some(v => v.status === 'archived')) throw new Error('Участок входит в архивный вариант')
  const approved = owners.find(v => v.status === 'approved')
  if (approved?.id !== req.confirmedVariantId) throw new Error('Проверьте смену статуса утверждённого варианта')
  const existing = listSurfacesBySegment(segment.id)
  if (JSON.stringify(existing.map(f => f.id)) !== JSON.stringify(req.expectedSurfaceIds)) {
    throw new Error('Покрытие уже изменилось. Откройте маршрут заново')
  }
  let from = 0
  const length = segmentLengthM(segment)
  let to = length
  if (req.range !== undefined) {
    const range = req.range
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite)) throw new Error('Укажите границы в метрах')
    from = range[0]
    to = range[1]
    if (active) {
      const path = listVariantSegments(active.id).map(link => getSegment(link.segmentId)!)
      const index = path.findIndex(s => s.id === segment.id)
      if (variantSteps(path)[index].reverse) [from, to] = [length - to, length - from]
    }
  }
  if (from < 0 || to > length || from >= to) throw new Error('Границы должны находиться внутри участка, начало — раньше конца')
  if (approved) updateVariant(approved.id, { status: 'draft' })
  for (const fragment of existing) {
    if (req.range !== undefined && (fragment.toM <= from || fragment.fromM >= to)) continue
    deleteSurface(fragment.id)
    if (fragment.fromM < from) createSurface({ ...fragment, toM: from })
    if (req.range !== undefined && fragment.toM > to) createSurface({ ...fragment, fromM: to })
  }
  createSurface({ segmentId: segment.id, fromM: from, toM: to, surface, source: 'manual' })
}

export function resetOsmSurface(segment: Segment, expectedIds: unknown): void {
  const surface = segment.osmWayId && getOsmSurface(segment.osmWayId)
  if (!surface || segment.state !== 'snapped') throw new Error('Привяжите участок к дороге из загруженного района')
  const existing = listSurfacesBySegment(segment.id)
  if (JSON.stringify(existing.map(f => f.id)) !== JSON.stringify(expectedIds)) {
    throw new Error('Покрытие уже изменилось. Откройте маршрут заново')
  }
  for (const fragment of existing) deleteSurface(fragment.id)
  createSurface({ segmentId: segment.id, fromM: 0, toM: segmentLengthM(segment), surface, source: 'osm' })
}
