// Подготовка к работе без интернета: кэш троп для привязки (ФТ-06, ФТ-13) и
// заблаговременная загрузка троп и подложек для выбранной области (ФТ-15).
// Модуль не импортирует ни electron, ни node: его собирают все три части.

import type { TileLayer } from './model'
import type { District } from './osm'

/** Наименьший масштаб заблаговременной загрузки подложек: мельче — обзор всего района. */
export const PREFETCH_MIN_ZOOM = 8

/**
 * Наибольший масштаб заблаговременной загрузки по слоям. Политика
 * tile.openstreetmap.org запрещает массовую загрузку тайлов с z17 для работы
 * офлайн, поэтому OSM — до 16; крупнее карта догружается при просмотре.
 */
export const PREFETCH_MAX_ZOOM: Record<TileLayer, number> = { osm: 16, google_sat: 18, yandex_sat: 18 }

/** Не больше стольких тайлов за одну загрузку (вместе с уже сохранёнными). */
export const PREFETCH_MAX_TILES = 40_000

/** Сторона области, градусы: как у района OSM. */
export const PREFETCH_MAX_SPAN_DEG = 2

/** Ячейка кэша троп вне района — 1/50° (около 2,2 × 1,2 км на широте Екатеринбурга). */
export const TRAIL_CELLS_PER_DEGREE = 50

export interface AreaPrefetchRequest {
  area: District
  /** Загрузить дороги и тропы OSM для привязки. */
  trails: boolean
  layers: TileLayer[]
  minZoom: number
  /** Общий предел; у каждого слоя дополнительно действует PREFETCH_MAX_ZOOM. */
  maxZoom: number
}

export interface LayerPrefetchEstimate {
  layer: TileLayer
  /** Масштабы слоя после ограничения PREFETCH_MAX_ZOOM; minZoom > maxZoom — слой пропускается. */
  minZoom: number
  maxZoom: number
  tiles: number
  /** Уже в кэше — не загружаются заново. */
  cached: number
  /** Ожидаемый объём новых тайлов по среднему размеру тайла слоя в кэше. */
  estimatedBytes: number
}

export interface AreaPrefetchEstimate {
  trails: {
    /** Ячеек троп в области. */
    cells: number
    /** Не покрыты ни районом, ни прошлыми загрузками. */
    pending: number
  }
  layers: LayerPrefetchEstimate[]
  totalTiles: number
  downloadTiles: number
  estimatedBytes: number
  cacheUsedBytes: number
  /** 0 — кэш подложек без ограничения. */
  cacheLimitBytes: number
  /** Почему загрузку нельзя начать; null — можно. */
  blocker: string | null
  warnings: string[]
}

export type AreaPrefetchPhase = 'idle' | 'trails' | 'tiles' | 'done' | 'stopped'

export interface AreaPrefetchStatus {
  running: boolean
  phase: AreaPrefetchPhase
  request: AreaPrefetchRequest | null
  trails: { completed: number; total: number; ways: number; retrying: boolean; error: string | null }
  tiles: {
    completed: number
    total: number
    downloaded: number
    cached: number
    /** Источник не отдал тайл (за пределами покрытия). */
    missing: number
    failed: number
    bytes: number
    layer: TileLayer | null
  }
  /** Слои, загрузка которых остановлена из-за сбоев сети. */
  layerErrors: { layer: TileLayer; message: string }[]
  error: string | null
  startedAt: string | null
  finishedAt: string | null
}

/** Состав локального кэша троп для привязки. */
export interface TrailCacheStats {
  district: {
    ways: number
    bounds: District | null
    updatedAt: string | null
  }
  /** Подгружено за границами района: при привязке и заблаговременной загрузкой. */
  outside: {
    ways: number
    cells: number
    areaKm2: number
  }
  totalWays: number
  /** Примерный объём геометрии и тегов в базе, байты. */
  bytes: number
  /** Сохранённые части незавершённой загрузки района. */
  pendingParts: number
  pendingBytes: number
  /** Сейчас идёт загрузка района или области — очистка недоступна. */
  busy: boolean
}

/** outside — только подгруженное вне района; all — все данные OSM. */
export type TrailCacheScope = 'outside' | 'all'
