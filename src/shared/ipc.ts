// Контракт между основным процессом, preload и интерфейсом.
// Модуль не должен импортировать ни electron, ни node: его собирают все три части.

import type { LineString, Position, Route } from './model'

export const IpcChannel = {
  GetAppInfo: 'app:get-info',
  GpxPickFiles: 'gpx:pick-files',
  GpxImportFiles: 'gpx:import-files',
  ListRoutes: 'routes:list',
  LoadRoute: 'routes:load',
  DeleteRoute: 'routes:delete'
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

export interface MapRoute extends Pick<Route, 'id' | 'name' | 'year'> {
  lines: Position[][]
}

/** API, который preload публикует в `window.maytrail`. */
export interface MayTrailApi {
  getAppInfo(): Promise<AppInfo>
  /** Открывает диалог выбора GPX-файлов (можно несколько); null — выбор отменён. */
  pickGpxFiles(): Promise<GpxPickedFile[] | null>
  /** Импортирует файлы как архивные маршруты года year, возвращает отчёт импорта. */
  importGpxFiles(paths: string[], year: number): Promise<GpxImportReport>
  listRoutes(): Promise<Route[]>
  loadRoute(id: number): Promise<MapRoute>
  deleteRoute(id: number): Promise<void>
}
