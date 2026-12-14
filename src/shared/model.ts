// Доменная модель данных. Согласована с ТЗ, раздел 7 («узел — участок — вариант —
// маршрут») и ответами заказчика. Типы соответствуют строкам таблиц SQLite
// (см. src/main/schema.ts); сам маппинг snake_case-колонок в эти объекты делает
// основной процесс на границе IPC.

// Покрытие участка (ФТ-08). Скорости по каждому типу — в настройках.
export const SURFACES = ['asphalt', 'ground', 'trail', 'unknown'] as const
export type Surface = (typeof SURFACES)[number]

// Источник данных о покрытии (ФТ-08): из OpenStreetMap или задано вручную.
// Ручное покрытие не сбрасывается при обновлении данных OSM.
export const SURFACE_SOURCES = ['osm', 'manual'] as const
export type SurfaceSource = (typeof SURFACE_SOURCES)[number]

// Состояние участка (ТЗ 6.3): привязан, без привязки, привязка устарела,
// не сопоставлен (последнее — для выравнивания архива, ФТ-10).
export const SEGMENT_STATES = ['snapped', 'not_snapped', 'snap_outdated', 'not_matched'] as const
export type SegmentState = (typeof SEGMENT_STATES)[number]

// Статус варианта (ФТ-05): черновик, утверждённый, архивный.
export const VARIANT_STATUSES = ['draft', 'approved', 'archived'] as const
export type VariantStatus = (typeof VARIANT_STATUSES)[number]

// Слой подложки (ФТ-01, ФТ-15). Ключ кэша тайлов. Слой «Яндекс (схема)»
// отключён: официальный Tiles API требует ключ и для работы приложения
// не нужен (ФТ-01 достаточно OSM и спутников).
export const TILE_LAYERS = ['osm', 'google_sat', 'yandex_sat'] as const
export type TileLayer = (typeof TILE_LAYERS)[number]

// Проекция тайлов слоя. OSM и Google — сферический веб-меркатор (EPSG:3857),
// спутник Яндекса — эллипсоидальный (EPSG:3395); от проекции зависит CRS карты
// Leaflet и совпадение координат после смены подложки (ФТ-01).
export type TileProjection = 'EPSG:3857' | 'EPSG:3395'

// Вся геометрия хранится как GeoJSON: координаты в порядке [lng, lat]
// (стандарт GeoJSON — совпадает с Leaflet GeoJSON и Turf.js).
export type Position = [lng: number, lat: number]

export function isPosition(point: unknown): point is Position {
  return Array.isArray(point) && point.length === 2 &&
    point.every(Number.isFinite) && Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= 90
}

export interface LineString {
  type: 'LineString'
  coordinates: Position[]
}

// Маршрут (Route): год, название, признак архива, «не привязывать».
// Архивные маршруты (isArchive) — треки прошлых лет из GPX.
export interface Route {
  id: number
  name: string
  year: number
  isArchive: boolean
  doNotSnap: boolean
  /** Когда архивный трек выровнен (ФТ-10); null — не выровнен. */
  alignedAt: string | null
  createdAt: string
  updatedAt: string
}

// Узел (Node) — общая точка, где варианты расходятся или сходятся.
// Один узел — одна координата, поэтому хранится скалярными lat/lng,
// а не GeoJSON-строкой (в отличие от линий).
export interface Node {
  id: number
  routeId: number
  lat: number
  lng: number
}

/** Границы последовательных линий OSM как доли длины участка, от 0 до 1. */
export interface OsmWayPart {
  osmId: string
  endFraction: number
}

// Участок (Segment) между двумя узлами. Геометрия — GeoJSON LineString.
// lengthM — кэш длины в метрах (ФТ-07), пересчитывается после правки.
export interface Segment {
  id: number
  routeId: number
  startNodeId: number
  endNodeId: number
  geometry: LineString
  lengthM: number | null
  doNotSnap: boolean
  state: SegmentState
  osmWayId: string | null
  osmWayParts?: OsmWayPart[]
  createdAt: string
  updatedAt: string
}

/** В том числе привязка к архивному треку без идентификатора OSM. */
export function hadSnap(segment: Pick<Segment, 'state' | 'osmWayId'>): boolean {
  return segment.state === 'snapped' || segment.state === 'snap_outdated' || segment.osmWayId !== null
}

// Фрагмент покрытия участка. У участка может быть несколько типов покрытия
// (ТЗ 5.3): от/до заданы в метрах от начала участка.
export interface SegmentSurface {
  id: number
  segmentId: number
  fromM: number
  toM: number
  surface: Surface
  source: SurfaceSource
}

// Вариант (Variant) — упорядоченный список участков, статус.
export interface Variant {
  id: number
  routeId: number
  name: string | null
  status: VariantStatus
  createdAt: string
  updatedAt: string
}

// Порядок участка внутри варианта (position — от 0).
export interface VariantSegment {
  variantId: number
  segmentId: number
  position: number
  reversed: boolean
}

// Дорога/тропа OpenStreetMap (локальный кэш Overpass, ФТ-06, ФТ-08, ФТ-13).
// tags — сырые теги OSM (highway, surface, …), чтобы перемапить покрытие
// без повторной выгрузки.
export interface OsmWay {
  id: number
  osmId: string
  geometry: LineString
  tags: Record<string, string>
  surface: Surface
}

// Запись кэша тайла (ФТ-15). Файл PNG/JPG лежит на диске, в БД — только
// метаданные для LRU-вытеснения и ограничения объёма. В резервную копию
// тайлы не входят.
export interface Tile {
  layer: TileLayer
  z: number
  x: number
  y: number
  ext: string
  sizeBytes: number
  accessedAt: string
}

// Настройки (ФТ-13): единственная строка (id = 1). Сюда же — пароль (ФТ-12).
export interface Settings {
  id: 1
  speedAsphalt: number
  speedGround: number
  speedTrail: number
  speedUnknown: number
  snapToleranceM: number
  alignToleranceM: number
  districtMinLat: number
  districtMinLng: number
  districtMaxLat: number
  districtMaxLng: number
  tileCacheLimitMb: number
  // Автоматически переключаться на OpenStreetMap, когда подложка стабильно
  // не отвечает по сети (5.3 ТЗ); если выключено — остаёмся на выбранном
  // слое с серыми тайлами «нет в кэше».
  suggestResnap: boolean
  autoFallbackOsm: boolean
  // Резервная копия (ФТ-14): напоминание в списке маршрутов, если копии нет
  // дольше этого числа дней (0 — не напоминать).
  backupReminderDays: number
  // Последняя копия, сохранённая с этого компьютера: время (UTC, как
  // datetime('now')), путь и размер. Копия эти поля не переносит.
  lastBackupAt: string | null
  lastBackupPath: string | null
  lastBackupBytes: number | null
  passwordHash: string | null
  passwordSalt: string | null
  // Работа без пароля выбрана пользователем (ФТ-12). Действует, только пока
  // пароль не задан; false при пустом пароле — выбор ещё не сделан.
  passwordDisabled: boolean
}
