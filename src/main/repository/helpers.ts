import type { LineString, Position } from '@shared/model'

// Вспомогательные функции слоя доступа к БД: маппинг значений и bbox для
// RTree-индексов.

/** Прямоугольник (bounding box) линии. Используется пространственными индексами. */
export interface Bbox {
  minLng: number
  maxLng: number
  minLat: number
  maxLat: number
}

/** SQLite не имеет булева типа: INTEGER 0/1 -> boolean. */
export function toBoolean(value: number): boolean {
  return value !== 0
}

/** boolean -> INTEGER 0/1 для записи в базу. */
export function toInteger(value: boolean): number {
  return value ? 1 : 0
}

/** GeoJSON-строка из колонки -> объект LineString. */
export function parseLineString(value: string): LineString {
  return JSON.parse(value) as LineString
}

/** Объект LineString -> GeoJSON-строка для колонки. */
export function stringifyLineString(geometry: LineString): string {
  return JSON.stringify(geometry)
}

/** JSON-объект тегов OSM из колонки -> Record<string, string>. */
export function parseTags(value: string): Record<string, string> {
  return JSON.parse(value) as Record<string, string>
}

/** Bounding box по координатам LineString (координаты в порядке [lng, lat]). */
export function bboxOf(geometry: LineString): Bbox {
  let minLng = Number.POSITIVE_INFINITY
  let maxLng = Number.NEGATIVE_INFINITY
  let minLat = Number.POSITIVE_INFINITY
  let maxLat = Number.NEGATIVE_INFINITY
  for (const [lng, lat] of geometry.coordinates) {
    if (lng < minLng) minLng = lng
    if (lng > maxLng) maxLng = lng
    if (lat < minLat) minLat = lat
    if (lat > maxLat) maxLat = lat
  }
  return { minLng, maxLng, minLat, maxLat }
}

const EARTH_RADIUS_M = 6371008.8 // средний радиус Земли (IUGG)

/** Длина ломаной в метрах по формуле гаверсинусов (координаты [lng, lat]). */
export function polylineLengthM(points: readonly Position[]): number {
  let total = 0
  for (let i = 1; i < points.length; i++) {
    total += haversineM(points[i - 1], points[i])
  }
  return total
}

function haversineM([lng1, lat1]: Position, [lng2, lat2]: Position): number {
  const toRad = Math.PI / 180
  const dLat = (lat2 - lat1) * toRad
  const dLng = (lng2 - lng1) * toRad
  const sinLat = Math.sin(dLat / 2)
  const sinLng = Math.sin(dLng / 2)
  const a = sinLat * sinLat + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * sinLng * sinLng
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)))
}
