// Реестр подложек (ФТ-01, ФТ-15) — единый источник сведений о слоях для
// основного процесса (шаблон URL для загрузки, формат кэша) и интерфейса
// (название, проекция, атрибуция для переключателя). Модуль не импортирует
// ни electron, ни node: его собирают все три части приложения.

import type { TileLayer, TileProjection } from './model'

/** Описание одного слоя подложки. */
export interface TileLayerDef {
  /** Идентификатор — ключ кэша тайлов (таблица tile, ФТ-15). */
  id: TileLayer
  /** Название для переключателя подложек. */
  title: string
  projection: TileProjection
  /** Шаблон URL: {z}/{x}/{y} — координаты тайла, {s} — поддомен. */
  urlTemplate: string
  /** Подстановки для {s}; пусто — шаблон без {s}. */
  subdomains: readonly string[]
  /** Формат тайлов: расширение файла в кэше и тип blob в renderer. */
  ext: 'png' | 'jpg'
  minZoom: number
  maxZoom: number
  /**
   * Слою нужен API-ключ (подставляется в {apikey} шаблона из настроек).
   * Без ключа запросы не выполняются — тайлы «нет в кэше».
   */
  apiKeyRequired?: boolean
  /** Источник данных в углу карты (Leaflet attribution). */
  attribution: string
}

// Спутниковые слои — только фон: данные для расчётов всегда из OpenStreetMap
// (ФТ-01). Официального тайлового API у Google и Яндекса нет — используются
// де-факто публичные эндпоинты их веб-карт.
export const TILE_LAYER_DEFS: readonly TileLayerDef[] = [
  {
    id: 'osm',
    title: 'OpenStreetMap',
    projection: 'EPSG:3857',
    urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    subdomains: [],
    ext: 'png',
    minZoom: 0,
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">участники OpenStreetMap</a>'
  },
  {
    id: 'google_sat',
    title: 'Google (спутник)',
    projection: 'EPSG:3857',
    urlTemplate: 'https://mt{s}.google.com/vt/lyrs=s&hl=ru&x={x}&y={y}&z={z}',
    subdomains: ['0', '1', '2', '3'],
    ext: 'jpg',
    minZoom: 0,
    maxZoom: 20,
    attribution: 'Изображения &copy; Google'
  },
  {
    id: 'yandex_sat',
    title: 'Яндекс (спутник)',
    projection: 'EPSG:3395',
    urlTemplate: 'https://sat{s}.maps.yandex.net/tiles?l=sat&x={x}&y={y}&z={z}',
    subdomains: ['01', '02', '03', '04'],
    ext: 'jpg',
    minZoom: 0,
    maxZoom: 20,
    attribution: '&copy; Яндекс.Карты'
  },
  {
    // Официальный Tiles API Яндекс.Карт (бесплатный тариф, до 30 RPS): только
    // слой «схема», спутник и гибрид им не предоставляются. web_mercator —
    // чтобы совпадать с EPSG:3857 остальных слоёв (по умолчанию API отдаёт
    // эллиптический Меркатор).
    id: 'yandex_map',
    title: 'Яндекс (схема)',
    projection: 'EPSG:3857',
    urlTemplate:
      'https://tiles.api-maps.yandex.ru/v1/tiles/?apikey={apikey}&lang=ru_RU&projection=web_mercator&l=map&z={z}&x={x}&y={y}',
    subdomains: [],
    ext: 'png',
    minZoom: 0,
    maxZoom: 20,
    apiKeyRequired: true,
    attribution: '&copy; <a href="https://yandex.ru/maps">Яндекс.Карты</a>'
  }
]

/** Описание слоя по идентификатору; бросает ошибку для неизвестного слоя. */
export function tileLayerDef(id: TileLayer): TileLayerDef {
  const def = TILE_LAYER_DEFS.find(item => item.id === id)
  if (def === undefined) throw new Error(`Неизвестный слой подложки: ${id}`)
  return def
}
