import { confirmVariantEdit } from './variantEdit'
import { SURFACES, type Segment, type SegmentSurface, type Variant } from '@shared/model'
import { fillOsmSurfaces } from './osm/segmentBindings'
import { segmentLengthM } from './routeOverview'
import { variantSteps } from '@shared/variantPath'
import {
  createSurface, deleteSurface, getOsmSurface, getSegment, listSurfacesBySegment, listVariantSegments, updateSurface
} from './repository'

/** Границы интервалов сохраняют свою долю длины при изменении формы участка. */
export function resizeSurfaceIntervals(fragments: SegmentSurface[], oldLength: number, newLength: number, osm: 'keep' | 'discard'): void {
  for (const fragment of fragments) {
    if (osm === 'discard' && fragment.source === 'osm') {
      deleteSurface(fragment.id)
      continue
    }
    if (oldLength <= 0 || oldLength === newLength) continue
    const fromM = Math.max(0, Math.min(1, fragment.fromM / oldLength)) * newLength
    const toM = Math.max(0, Math.min(1, fragment.toM / oldLength)) * newLength
    if (fromM < toM) updateSurface(fragment.id, { fromM, toM })
    else deleteSurface(fragment.id)
  }
}

/** Интервал в интерфейсе отсчитывается от начала участка по ходу выбранного варианта. */
export function editSurface(segment: Segment, owners: Variant[], active: Variant | undefined, req: Record<string, unknown>): void {
  const surface = SURFACES.find(value => value === req.surface)
  if (!surface) throw new Error('Выберите тип покрытия')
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
  confirmVariantEdit(owners, req.confirmedVariantId)
  for (const fragment of existing) {
    if (req.range !== undefined && (fragment.toM <= from || fragment.fromM >= to)) continue
    deleteSurface(fragment.id)
    if (fragment.fromM < from) createSurface({ ...fragment, toM: from })
    if (req.range !== undefined && fragment.toM > to) createSurface({ ...fragment, fromM: to })
  }
  createSurface({ segmentId: segment.id, fromM: from, toM: to, surface, source: 'manual' })
}

export function resetOsmSurface(segment: Segment, expectedIds: unknown): void {
  if (!segment.osmWayId || segment.state !== 'snapped') throw new Error('Привяжите участок к дороге из загруженного района')
  const length = segmentLengthM(segment)
  const parts = segment.osmWayParts ?? [{ osmId: segment.osmWayId, endFraction: 1 }]
  const ends = parts.map(part => {
    const surface = getOsmSurface(part.osmId)
    if (!surface) throw new Error('Нет локальных данных о покрытии одной из троп участка')
    return { surface, toM: part.endFraction * length }
  })
  const existing = listSurfacesBySegment(segment.id)
  if (JSON.stringify(existing.map(f => f.id)) !== JSON.stringify(expectedIds)) {
    throw new Error('Покрытие уже изменилось. Откройте маршрут заново')
  }
  for (const fragment of existing) deleteSurface(fragment.id)
  fillOsmSurfaces(segment.id, ends)
}
