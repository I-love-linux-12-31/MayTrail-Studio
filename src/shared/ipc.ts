// Контракт между основным процессом, preload и интерфейсом.
// Модуль не должен импортировать ни electron, ни node: его собирают все три части.

import type {
  ArchiveCandidate, ArchiveEdits, ArchivePair, ArchiveSearch, WholeArchiveProgress, WholeArchiveSearch
} from './archiveAlignment'
import type { WayEdge } from './magneticLine'
import type { ArchiveShift } from './archiveShift'
import type { District, OsmDownloadStatus, OsmMapLines, SnapCandidate, SnapProgress } from './osm'
import type { AreaPrefetchEstimate, AreaPrefetchRequest, AreaPrefetchStatus, TrailCacheScope, TrailCacheStats } from './offline'
import type { AuthResult, AuthStatus } from './auth'
import type {
  LineString,
  Node,
  Position,
  Route,
  Segment,
  SegmentSurface,
  Surface,
  Settings,
  TileLayer,
  Variant,
  VariantStatus
} from './model'

export const IpcChannel = {
  GetAppInfo: 'app:get-info',
  OsmStatus: 'osm:status',
  OsmDownload: 'osm:download',
  OsmStop: 'osm:stop',
  OsmLines: 'osm:lines',
  OsmLinesChanged: 'osm:lines-changed',
  OsmSearch: 'osm:search',
  OsmSearchProgress: 'osm:search-progress',
  OsmSearchCancel: 'osm:search-cancel',
  OsmCacheStats: 'osm:cache-stats',
  OsmCacheClear: 'osm:cache-clear',
  OfflineEstimate: 'offline:estimate',
  OfflineStart: 'offline:start',
  OfflineStop: 'offline:stop',
  OfflineStatus: 'offline:status',
  AuthStatus: 'auth:status',
  AuthCreatePassword: 'auth:create-password',
  AuthSkipPassword: 'auth:skip-password',
  AuthLogin: 'auth:login',
  AuthLock: 'auth:lock',
  AuthChangePassword: 'auth:change-password',
  AuthDisablePassword: 'auth:disable-password',
  GpxPickFiles: 'gpx:pick-files',
  GpxInspect: 'gpx:inspect',
  GpxSaveReport: 'gpx:save-report',
  GpxImportFiles: 'gpx:import-files',
  RoutesOpenEditor: 'routes:open-editor',
  RoutesEditSegment: 'routes:edit-segment',
  RoutesManage: 'routes:manage',
  RoutesVariant: 'routes:variant',
  RoutesPreviewDeleteNode: 'routes:preview-delete-node',
  RoutesDeleteNode: 'routes:delete-node',
  RoutesMoveNode: 'routes:move-node',
  RoutesHistory: 'routes:history',
  RoutesCreate: 'routes:create',
  RoutesDrawLine: 'routes:draw-line',
  RoutesList: 'routes:list',
  RoutesOverview: 'routes:overview',
  RoutesDetails: 'routes:details',
  RoutesTrack: 'routes:track',
  ArchiveTrack: 'archive:track',
  ArchiveShift: 'archive:shift',
  ArchiveSave: 'archive:save',
  CompareRoute: 'compare:route',
  CompareRouteSave: 'compare:route-save',
  CompareSplit: 'compare:split',
  ArchiveSearchAll: 'archive:search-all',
  ArchiveSearchProgress: 'archive:search-progress',
  ArchiveSearchCancel: 'archive:search-cancel',
  RoutesExport: 'routes:export',
  RoutesExportFolder: 'routes:export-folder',
  RoutesExportVariants: 'routes:export-variants',
  TilesGet: 'tiles:get',
  TilesCacheStats: 'tiles:cache-stats',
  TilesCacheClear: 'tiles:cache-clear',
  SettingsGet: 'settings:get',
  SettingsUpdate: 'settings:update',
  BackupSave: 'backup:save',
  BackupPick: 'backup:pick',
  BackupRestore: 'backup:restore',
  BackupReveal: 'backup:reveal'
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
  trackYear: number | null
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
}

export type GpxDestination = 'archive' | 'work'

/** Строка отчёта по одному файлу. */
export interface GpxFileReport {
  destination: GpxDestination
  year: number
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

/** Вариант в сводке маршрута: статус и длина по его участкам. */
export interface VariantSummary {
  id: number
  name: string | null
  status: VariantStatus
  /** Сумма длин участков варианта, метры. */
  lengthM: number
}

/** Строка списка маршрутов и архива по годам (экран «Маршруты»). */
export interface RouteSummary {
  route: Route
  /** Варианты в порядке создания (id): A, B, C… */
  variants: VariantSummary[]
  /** Длина утверждённого варианта, иначе первого, иначе всех участков; null — участков нет. */
  lengthM: number | null
  segmentCount: number
  /** Участков в состоянии «не сопоставлен» (ФТ-10). */
  notMatchedCount: number
}

/** Участок с фрагментами покрытия; lengthM всегда заполнена (из кэша или по геометрии). */
export interface SegmentDetails extends Segment {
  lengthM: number
  surfaces: SegmentSurface[]
}

/** Вариант с упорядоченным списком участков. */
export interface VariantDetails extends Variant {
  segmentIds: number[]
  reversedSegmentIds: number[]
}

export type VariantAction =
  | { kind: 'approve'; previousId: number | null }
  | { kind: 'rename'; name: string; confirmedVariantId?: number }
  | { kind: 'duplicate' | 'archive' | 'delete' }

export type RouteAction = { kind: 'doNotSnap' | 'aligned'; value: boolean } | { kind: 'year'; year: number } | { kind: 'rename'; name: string } | { kind: 'archive' | 'delete' }

export type BranchAnchor =
  | { variantId: number; nodeId: number; index: number; extend?: true }
  | { variantId: number; segmentId: number; edgeIndex: number; expected: Position[] }

export interface NewRouteRequest {
  archiveFrom?: number
  copyFrom?: number
  name: string
  year: number
  doNotSnap: boolean
}

export interface DrawLineRequest {
  confirmedVariantId?: number
  edges?: (WayEdge | null)[]
  endNodeId?: number
  endVariantId?: number
  branch?: BranchAnchor
  routeId: number
  existingVariantCount: number
  points: Position[]
}

/** Полная структура маршрута для редактора: узлы, участки, варианты. */
export interface RouteDetails {
  route: Route
  nodes: Node[]
  segments: SegmentDetails[]
  variants: VariantDetails[]
}

export interface NodeDeletionPreview {
  before: LineString[]
  after: LineString[]
  version: string
}

export interface EditorDetails extends RouteDetails {
  history: { undo: number | null; redo: number | null }
}

export type VertexEdit =
  | { kind: 'insert' | 'move'; index: number; point: Position }
  | { kind: 'remove'; index: number }

export type SegmentEdit =
  | VertexEdit
  | { kind: 'applySnap'; candidate: SnapCandidate }
  | { kind: 'resetOsmSurface'; expectedSurfaceIds: number[] }
  | { kind: 'doNotSnap'; value: boolean }
  | { kind: 'surface'; surface: Surface; range?: [number, number]; expectedSurfaceIds: number[]; confirmedVariantId?: number }
  | { kind: 'split'; index: number; point: Position }
  | { kind: 'shift'; offset: Position }
  | { kind: 'deleteSegment' }

export type SegmentEditRequest = SegmentEdit & {
  confirmedVariantId?: number
  routeId: number
  variantId: number | null
  segmentId: number
  expected: Position[]
}

export interface ArchiveTrackSnapshot {
  details: RouteDetails
  version: string
}

/** Разделение участка в сравнении: точка на ребре index (как у «Разделить участок» в редакторе). */
export interface CompareSplitRequest {
  version: string
  segmentId: number
  /** Линия участка, которую видел пользователь: защита от устаревшего снимка. */
  expected: Position[]
  index: number
  point: Position
  /** Согласие перевести утверждённый вариант рабочего маршрута в черновик. */
  confirmedVariantId?: number
}

/** Геометрия маршрута для показа и экспорта. */
export interface RouteTrack {
  routeId: number
  lines: LineString[]
}

/** Формат экспорта маршрута (ФТ-11): GPX, KML или KMZ. */
export type RouteExportFormat = 'gpx' | 'kml' | 'kmz'

export interface VariantExportRequest {
  routeId: number
  folder: string
  variantIds: number[]
  formats: RouteExportFormat[]
}

/** Результат одиночного экспорта, null при отмене выбора файла. */
export interface RouteExportResult {
  path: string | null
}

// --- Подложки карты (ФТ-01, ФТ-15) -------------------------------------------

/**
 * При попадании в кэш или успешной загрузке возвращаются байты изображения.
 * offline означает промах кэша без сети, miss — отсутствие тайла у источника.
 * Для обоих карта показывает «нет в кэше». Только network означает сбой слоя.
 */
export type TileResult =
  | { ok: true; data: Uint8Array; ext: string; fromCache: boolean }
  | { ok: false; reason: 'miss' | 'offline' | 'network'; message?: string }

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

// --- Настройки ---------------------------------------------------------------

/**
 * Настройки в том виде, в котором их видит интерфейс: без хэша и соли пароля.
 * Режим входа интерфейс узнаёт из getAuthStatus.
 */
export type AppSettings = Omit<Settings, 'passwordHash' | 'passwordSalt' | 'passwordDisabled'>

/** Поля настроек, которые интерфейс может менять через updateSettings. */
export type AppSettingsPatch = Partial<
  Pick<
    AppSettings,
    | 'speedAsphalt'
    | 'speedGround'
    | 'speedTrail'
    | 'speedUnknown'
    | 'snapToleranceM'
    | 'alignToleranceM'
    | 'tileCacheLimitMb'
    | 'autoFallbackOsm'
    | 'suggestResnap'
    | 'backupReminderDays'
  >
>

// --- Резервная копия (ФТ-14) -------------------------------------------------

/** Что лежит в копии или в текущей базе: маршруты в работе и архивные треки. */
export interface BackupContents {
  routes: number
  archiveRoutes: number
}

/** Файл резервной копии: где лежит, когда и какой версией сделан, что содержит. */
export interface BackupInfo extends BackupContents {
  path: string
  bytes: number
  /** Время создания копии, UTC в формате datetime('now'). */
  createdAt: string
  /** Версия MayTrail, сохранившая копию. */
  appVersion: string
}

/** Выбранная для восстановления копия и то, что она заменит. */
export interface BackupRestoreCandidate {
  backup: BackupInfo
  current: BackupContents
}

export interface BackupRestoreResult {
  restored: BackupInfo
  /** Автоматическая копия данных, бывших до восстановления. */
  safetyCopy: string
}

/**
 * API, который preload публикует в `window.maytrail`. Всё, кроме getAppInfo и
 * методов входа (кроме changePassword и disablePassword), до входа по паролю
 * отклоняется основным процессом (ФТ-12). Без пароля вход не нужен.
 */
export interface MayTrailApi {
  osmLines(bounds: District): Promise<OsmMapLines>
  onOsmLinesChanged(callback: () => void): () => void
  osmStatus(): Promise<OsmDownloadStatus>
  downloadOsm(district: District): Promise<OsmDownloadStatus>
  stopOsm(): Promise<OsmDownloadStatus>
  findSnap(segmentId: number, requestId?: string, progress?: (value: SnapProgress) => void): Promise<SnapCandidate[]>
  cancelSnap(requestId: string): Promise<void>
  /** Состав кэша троп для привязки: район, подгруженное вне района, незавершённая загрузка. */
  getTrailCacheStats(): Promise<TrailCacheStats>
  /** Очищает кэш троп: outside — подгруженное вне района, all — все данные OSM. */
  clearTrailCache(scope: TrailCacheScope): Promise<TrailCacheStats>
  /** Сколько троп и тайлов нужно загрузить для области и можно ли начать. */
  estimateAreaPrefetch(request: AreaPrefetchRequest): Promise<AreaPrefetchEstimate>
  /** Запускает заблаговременную загрузку области в фоне. */
  startAreaPrefetch(request: AreaPrefetchRequest): Promise<AreaPrefetchStatus>
  stopAreaPrefetch(): Promise<AreaPrefetchStatus>
  areaPrefetchStatus(): Promise<AreaPrefetchStatus>

  getAppInfo(): Promise<AppInfo>
  /**
   * «Крупный интерфейс» (макет S4): масштаб окна, 1 — обычный, 1,15 — крупный.
   * Работает в preload (webFrame), без основного процесса, поэтому и до входа.
   */
  setInterfaceScale(factor: number): void
  /** Задан ли пароль, сделан ли выбор при первом запуске и выполнен ли вход (ФТ-12). */
  getAuthStatus(): Promise<AuthStatus>
  /** Задаёт пароль (первый запуск или работа без пароля) и открывает доступ. */
  createPassword(password: string): Promise<AuthResult>
  /** Первый запуск: продолжить без пароля — приложение открывается сразу. */
  skipPassword(): Promise<AuthResult>
  /** Вход по паролю. */
  login(password: string): Promise<AuthResult>
  /** Блокировка: до следующего входа данные недоступны. */
  lock(): Promise<void>
  /** Смена пароля (настройки): нужен верный текущий пароль. */
  changePassword(currentPassword: string, newPassword: string): Promise<AuthResult>
  /** Отключение пароля (настройки): нужен верный текущий пароль. */
  disablePassword(currentPassword: string): Promise<AuthResult>
  /** Открывает диалог выбора GPX-файлов (можно несколько); null — выбор отменён. */
  inspectGpxPaths(paths: string[]): Promise<GpxPickedFile[]>
  saveGpxReport(text: string): Promise<boolean>
  pickGpxFiles(folder?: boolean): Promise<GpxPickedFile[] | null>
  /** При отсутствии назначения сохраняет маршруты в архив. */
  importGpxFiles(paths: string[], year: number, destination?: GpxDestination): Promise<GpxImportReport>
  createEmptyRoute(request: NewRouteRequest): Promise<number>
  drawRouteLine(request: DrawLineRequest): Promise<EditorDetails & { drawnVariantId: number }>
  openRouteEditor(routeId: number): Promise<EditorDetails>
  manageVariant(routeId: number, variantId: number, action: VariantAction): Promise<EditorDetails>
  previewDeleteNode(routeId: number, nodeId: number, from: Position, variantId: number): Promise<NodeDeletionPreview>
  deleteRouteNode(routeId: number, nodeId: number, from: Position, variantId: number, version?: string, confirmedVariantId?: number): Promise<EditorDetails>
  moveRouteNode(routeId: number, nodeId: number, from: Position, to: Position, confirmedVariantId?: number): Promise<EditorDetails>
  manageRoute(routeId: number, action: RouteAction): Promise<void>
  editSegment(request: SegmentEditRequest): Promise<EditorDetails & { snapResult?: { segmentId: number; snappedM: number; totalM: number } }>
  replayRouteEdit(routeId: number, direction: 'undo' | 'redo', id: number): Promise<EditorDetails>
  /** Все маршруты базы (архивные и текущие), упорядочены по году и названию. */
  listRoutes(): Promise<Route[]>
  /** Сводка всех маршрутов (варианты, длины) — для списка и архива по годам. */
  getRoutesOverview(): Promise<RouteSummary[]>
  /** Узлы, участки и варианты маршрута — для редактора. */
  getRouteDetails(routeId: number): Promise<RouteDetails>
  /** Геометрия одного маршрута для показа на карте. */
  getArchiveTrack(routeId: number): Promise<ArchiveTrackSnapshot>
  findArchiveMatch(request: ArchiveSearch, token: string): Promise<ArchiveCandidate[]>
  /** Пары участку во всех архивных треках; ход и найденное по пути приходят в progress. */
  searchWholeArchive(request: WholeArchiveSearch, token: string,
    progress: (status: WholeArchiveProgress) => void): Promise<ArchivePair[]>
  cancelArchiveSearch(token: string): Promise<void>
  saveArchiveEdits(routeId: number, version: string, edits: ArchiveEdits): Promise<ArchiveTrackSnapshot>
  shiftArchiveTrack(routeId: number, version: string, offset: Position | ArchiveShift[]): Promise<ArchiveTrackSnapshot>
  /** Рабочий маршрут, который правится в сравнении; архивный трек тогда служит ориентиром. */
  getCompareRoute(routeId: number): Promise<ArchiveTrackSnapshot>
  /** confirmedVariantId — согласие перевести затронутый утверждённый вариант в черновик. */
  saveCompareRoute(routeId: number, version: string, edits: ArchiveEdits, confirmedVariantId?: number): Promise<ArchiveTrackSnapshot>
  /** «Разделить» в сравнении: архивный трек или рабочий маршрут, записывается сразу. */
  splitCompareSegment(routeId: number, request: CompareSplitRequest): Promise<ArchiveTrackSnapshot>
  getRouteTrack(routeId: number): Promise<RouteTrack>
  /**
   * Экспортирует маршрут: открывает диалог сохранения с фильтрами GPX/KML/KMZ,
   * формат определяется по расширению выбранного имени файла.
   */
  exportRoute(routeId: number): Promise<RouteExportResult>
  pickExportFolder(): Promise<string | null>
  exportVariants(request: VariantExportRequest): Promise<string[]>
  /** Тайл подложки: кэш на диске, при промахе — загрузка и запись в кэш. */
  getTile(layer: TileLayer, z: number, x: number, y: number): Promise<TileResult>
  /** Статистика кэша тайлов по слоям — для настроек (ФТ-15). */
  getTileCacheStats(): Promise<TileCacheStats>
  /** Очищает кэш тайлов слоя; без слоя — весь кэш (включая остатки отключённых слоёв). */
  clearTileCache(layer?: TileLayer): Promise<void>
  /** Настройки приложения (единственная строка в базе), без данных пароля. */
  getSettings(): Promise<AppSettings>
  /** Частичное обновление настроек (набор полей ограничен в основном процессе). */
  updateSettings(patch: AppSettingsPatch): Promise<AppSettings>
  /** Сохраняет резервную копию в выбранный файл; null — выбор файла отменён. */
  saveBackup(): Promise<BackupInfo | null>
  /** Выбор и проверка файла копии перед восстановлением; null — выбор отменён. */
  pickBackup(): Promise<BackupRestoreCandidate | null>
  /** Заменяет маршруты, архив и настройки данными копии; текущие данные сохраняются автоматически. */
  restoreBackup(path: string): Promise<BackupRestoreResult>
  /** Показывает файл копии в папке (только копии, сделанные приложением). */
  revealBackup(path: string): Promise<void>
}
