import type { Position } from './model'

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
