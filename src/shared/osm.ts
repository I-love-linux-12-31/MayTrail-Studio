import type { Position, Surface } from './model'

export interface District {
  minLat: number
  minLng: number
  maxLat: number
  maxLng: number
}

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

export interface SnapProgress {
  retrying?: boolean
  completed: number
  total: number
}

export interface SnapCandidate {
  osmId: string
  name: string
  surface: Surface
  deviationM: number
  lengthM: number
  points: Position[]
  /** Границы заменяемой части в метрах вдоль исходной линии. */
  fromM: number
  toM: number
  partial: boolean
}
