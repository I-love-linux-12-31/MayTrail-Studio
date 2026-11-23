import type { DrawingWay } from './magneticLine'
import type { LineString, Position, Surface } from './model'

export interface District {
  minLat: number
  minLng: number
  maxLat: number
  maxLng: number
}

/** С этого масштаба редактор запрашивает локальную сеть дорог для видимой области. */
export const OSM_ROADS_MIN_ZOOM = 17

export const DEFAULT_MAP_DISTRICT: District = { minLat: 56.37, minLng: 60.14, maxLat: 57.06, maxLng: 61.12 }

export interface OsmDownloadStatus {
  running: boolean
  requestingDistrict: boolean
  retrying: boolean
  completed: number
  total: number
  error: string | null
  updatedAt: string | null
  loadedDistrict: District | null
  district: District
}

export interface OsmMapLines {
  roads: DrawingWay[]
  trails: DrawingWay[]
}

export interface SnapProgress {
  retrying?: boolean
  completed: number
  total: number
}

export interface SnapCandidate {
  /** Остальные линии после привязки: свободные концы, подходы и смежные участки. */
  adjacentLines?: LineString[]
  /** Для составной тропы — последний индекс точки каждой части в points. */
  parts?: { osmId: string; surface: Surface; endIndex: number }[]
  osmId: string
  name: string
  surface: Surface
  /** Линия OSM для выбора на карте, включая продолжение за пределами участка. */
  wayGeometry: LineString
  /** Свободный переход от закреплённого узла до начала или конца points. */
  startConnector?: boolean
  endConnector?: boolean
  deviationM: number
  lengthM: number
  points: Position[]
  /** Границы заменяемой части в метрах вдоль исходной линии. */
  fromM: number
  toM: number
  partial: boolean
}

export function snapCandidateMetrics(candidate: Pick<SnapCandidate, 'name' | 'partial' | 'deviationM' | 'lengthM'>): string {
  return `${snapCandidateLabel(candidate)} · отклонение ${Math.round(candidate.deviationM)} м · длина ${Math.round(candidate.lengthM)} м`
}

export function snapCandidateLabel(candidate: { name: string; partial: boolean }): string {
  return candidate.name + (candidate.partial ? ' · часть участка' : ' · весь участок')
}
