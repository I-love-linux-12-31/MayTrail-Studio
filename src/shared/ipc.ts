// Контракт между основным процессом, preload и интерфейсом.
// Модуль не должен импортировать ни electron, ни node: его собирают все три части.

import type { LineString, Route, Settings, TileLayer } from './model'

export const IpcChannel = {
  GetAppInfo: 'app:get-info',
  GpxPickFiles: 'gpx:pick-files',
  GpxImportFiles: 'gpx:import-files',
  RoutesList: 'routes:list',
  RoutesTrack: 'routes:track',
  RoutesExport: 'routes:export',
  TilesGet: 'tiles:get',
  TilesCacheStats: 'tiles:cache-stats',
  TilesCacheClear: 'tiles:cache-clear',
  SettingsGet: 'settings:get',
  SettingsUpdate: 'settings:update'
} as const

export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  sqlite: string
  platform: string
  arch: string
}

// --- Импорт GPX (ФТ-09) ------------------------------------------------------

/** Файл, выбранный в диалоге импорта GPX. */
export interface GpxPickedFile {
  /** Полный путь на диске — возвращается в основном процесс при импорте. */
  path: string
  /** Имя файла с расширением — для показа пользователю. */
  name: string
}

/** Строка отчёта по одному треку <trk> или маршруту <rte> из файла. */
export interface GpxRouteReport {
  kind: 'track' | 'route'
  /** Идентификатор записи в базе; null — сущность пропущена. */
  routeId: number | null
  name: string
  year: number
  pointCount: number
  lengthM: number | null
  imported: boolean
  /** Причина пропуска; для загруженных — null. */
  error: string | null
  /** Геометрия загруженного маршрута: renderer показывает её на карте для проверки. */
  geometry: LineString | null
}

/** Строка отчёта по одному файлу. */
export interface GpxFileReport {
  fileName: string
  /** Ошибка уровня файла (повреждён, не GPX, нет треков); тогда routes пуст. */
  error: string | null
  routes: GpxRouteReport[]
  /** Путевые точки <wpt> (КП, старт/финиш): в модели данных не хранятся, только счёт. */
  waypointCount: number
}

/** Отчёт импорта (ФТ-09, ТЗ 5.2): что загружено, что пропущено и почему. */
export interface GpxImportReport {
  files: GpxFileReport[]
  importedRoutes: number
  skippedRoutes: number
}

// --- Список маршрутов и экспорт (ФТ-09 показ архива, ФТ-11) ------------------

/** Геометрия маршрута, собранная из его вариантов/участков для показа и экспорта. */
export interface RouteTrack {
  routeId: number
  /** null — у маршрута нет ни одного участка. */
  geometry: LineString | null
}

/** Формат экспорта маршрута (ФТ-11): GPX, KML или KMZ. */
export type RouteExportFormat = 'gpx' | 'kml' | 'kmz'

/** Результат экспорта: путь записанного файла; null — выбор места отменён. */
export interface RouteExportResult {
  path: string | null
}

// --- Подложки карты (ФТ-01, ФТ-15) -------------------------------------------

/**
 * Ответ на запрос тайла: байты и формат (из кэша или из сети) либо причина
 * отсутствия. miss — тайла нет ни в кэше, ни у провайдера (офлайн, за
 * пределами покрытия): показывается серая заглушка «нет в кэше» (5.3 ТЗ);
 * network — сбой слоя, сигнал для переключения на OpenStreetMap.
 */
export type TileResult =
  | { ok: true; data: Uint8Array; ext: string; fromCache: boolean }
  | { ok: false; reason: 'miss' | 'network' }

/** Статистика кэша одного слоя подложки (ФТ-15). */
export interface TileLayerStats {
  layer: TileLayer
  /** Число тайлов слоя в кэше. */
  tiles: number
  /** Суммарный объём файлов слоя, байты. */
  bytes: number
}

/** Статистика кэша по слоям с итогом — для настроек (ФТ-15). */
export interface TileCacheStats {
  sources: TileLayerStats[]
  totalTiles: number
  totalBytes: number
}

/** API, который preload публикует в `window.maytrail`. */
export interface MayTrailApi {
  getAppInfo(): Promise<AppInfo>
  /** Открывает диалог выбора GPX-файлов (можно несколько); null — выбор отменён. */
  pickGpxFiles(): Promise<GpxPickedFile[] | null>
  /** Импортирует файлы как архивные маршруты года year, возвращает отчёт импорта. */
  importGpxFiles(paths: string[], year: number): Promise<GpxImportReport>
  /** Все маршруты базы (архивные и текущие), упорядочены по году и названию. */
  listRoutes(): Promise<Route[]>
  /** Геометрия одного маршрута для показа на карте. */
  getRouteTrack(routeId: number): Promise<RouteTrack>
  /**
   * Экспортирует маршрут: открывает диалог сохранения с фильтрами GPX/KML/KMZ,
   * формат определяется по расширению выбранного имени файла.
   */
  exportRoute(routeId: number): Promise<RouteExportResult>
  /** Тайл подложки: кэш на диске, при промахе — загрузка и запись в кэш. */
  getTile(layer: TileLayer, z: number, x: number, y: number): Promise<TileResult>
  /** Статистика кэша тайлов по слоям — для настроек (ФТ-15). */
  getTileCacheStats(): Promise<TileCacheStats>
  /** Очищает кэш тайлов слоя; без слоя — весь кэш (включая остатки отключённых слоёв). */
  clearTileCache(layer?: TileLayer): Promise<void>
  /** Настройки приложения (единственная строка в базе). */
  getSettings(): Promise<Settings>
  /** Частичное обновление настроек (набор полей ограничен в основном процессе). */
  updateSettings(patch: Partial<Settings>): Promise<Settings>
}
