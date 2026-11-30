import type { RouteDetails, VertexEdit } from './ipc'
import { hadSnap } from './model'
import type { LineString, Node, Position, Segment } from './model'
import type { SnapCandidate } from './osm'
import { archiveShiftGeometry, type ArchiveShift } from './archiveShift'
import { polylineLengthM } from './distance'
import { applyVertexEdit } from './vertexEditing'

export interface ArchiveSearch {
  routeId: number
  segmentId: number
  geometry: LineString
  tolerance: number
  /** null — поиск по OSM; число — год архива. С reference не учитывается. */
  year: number | null
  /** Ориентир сравнения — другой маршрут: линии его варианта (null — всех вариантов). */
  reference?: { routeId: number; variantId: number | null }
}

export interface ArchiveCandidate extends Pick<SnapCandidate, 'deviationM' | 'lengthM' | 'partial' | 'points' | 'fromM' | 'toM'> {
  key: string
  name: string
  reference: LineString
  osmId: string | null
}

/** Поиск пар участку по всему архиву: годы не выбираются. */
export type WholeArchiveSearch = Omit<ArchiveSearch, 'year'>

/** Лучшая пара участку в одном архивном треке. */
export interface ArchivePair extends ArchiveCandidate {
  year: number
  /** Доля длины участка, для которой найдена пара: от 0 до 1. */
  overlap: number
  /** Среднее отклонение на совпавшей части, метры; deviationM — наибольшее. */
  meanDeviationM: number
}

export interface WholeArchiveProgress {
  checked: number
  total: number
  /** Пары, найденные после предыдущего сообщения. */
  found: ArchivePair[]
}

export interface ArchiveEdits {
  nodes: Pick<Node, 'id' | 'lng' | 'lat'>[]
  segments: Pick<Segment, 'id' | 'geometry' | 'state' | 'osmWayId'>[]
}

export function moveArchiveDraft(details: RouteDetails, shifts: ArchiveShift[]): RouteDetails {
  const { nodeOffsets, geometries } = archiveShiftGeometry(details, shifts)
  return { ...details, nodes: details.nodes.map(n => {
    const d = nodeOffsets.get(n.id)
    return d ? { ...n, lng: n.lng + d[0], lat: n.lat + d[1] } : n
  }), segments: details.segments.map(s => {
    const geometry = geometries.get(s.id)
    return geometry ? { ...s, geometry, lengthM: polylineLengthM(geometry.coordinates),
      state: hadSnap(s) ? 'snap_outdated' : s.state } : s
  }) }
}

/**
 * Сдвиг в черновике рабочего маршрута — как в редакторе: привязка к тропе
 * устаревает и снимается, покрытие OSM при сохранении отбрасывается.
 */
export function moveRouteDraft(details: RouteDetails, shifts: ArchiveShift[]): RouteDetails {
  const moved = moveArchiveDraft(details, shifts)
  return { ...moved, segments: moved.segments.map((s, i) => s === details.segments[i] ? s : replacedLine(details.segments[i], s.geometry)) }
}

/** Участок рабочего маршрута с новой линией: прежняя привязка к тропе больше не верна. */
export function replacedLine<T extends Segment>(segment: T, geometry: LineString): T {
  return { ...segment, geometry, lengthM: polylineLengthM(geometry.coordinates),
    state: hadSnap(segment) ? 'snap_outdated' : 'not_snapped', osmWayId: null }
}

export function editArchiveVertex(details: RouteDetails, segmentId: number, edit: VertexEdit): RouteDetails {
  const segment = details.segments.find(s => s.id === segmentId)
  if (!segment) return details
  // В архивном черновике попадание в уже существующую вершину не создаёт шаг отмены.
  if (edit.kind !== 'remove') {
    const points = segment.geometry.coordinates
    const coincides = (p?: Position) => p?.[0] === edit.point[0] && p[1] === edit.point[1]
    if (coincides(points[edit.index]) || coincides(points[edit.index - 1]) ||
        (edit.kind === 'move' && coincides(points[edit.index + 1]))) return details
  }
  const change = applyVertexEdit(segment, edit)
  if ('error' in change) return details
  return { ...details, segments: details.segments.map(s => s.id === segmentId ? { ...s, ...change } : s) }
}

/** Снимки черновика сохраняют порядок объектов и разделяют неизменённые линии. */
export function archiveEdits(current: RouteDetails, saved: RouteDetails): ArchiveEdits {
  return {
    nodes: current.nodes.filter((n, i) => n.lng !== saved.nodes[i].lng || n.lat !== saved.nodes[i].lat)
      .map(({ id, lat, lng }) => ({ id, lat, lng })),
    segments: current.segments.filter((s, i) => {
      const old = saved.segments[i]
      return s.geometry !== old.geometry || s.state !== old.state || s.osmWayId !== old.osmWayId
    }).map(({ id, geometry, state, osmWayId }) => ({ id, geometry, state, osmWayId }))
  }
}
