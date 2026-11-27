import type { LineString, Route } from '@shared/model'
import { describeRoute, escapeXml, formatCoord } from '../exportXml'

// Запись GPX 1.1 при экспорте маршрута (ФТ-11). В файле сохраняются название
// маршрута, год и вариант — «название, год и вариант видны в свойствах трека»:
// название в <name>, год и вариант в <desc>. Геометрия выгружается как один
// <trk> с отдельной <trkseg> для каждого непрерывного фрагмента; внешние зависимости не используются.

/**
 * Строит GPX-документ для трека маршрута. variantName — название варианта,
 * из которого собрана геометрия; null, если у варианта нет имени.
 */
export function buildGpx(route: Route, variantName: string | null, geometry: LineString | LineString[]): string {
  const lines = Array.isArray(geometry) ? geometry : [geometry]
  const parts: string[] = []
  parts.push('<?xml version="1.0" encoding="UTF-8"?>')
  parts.push(
    '<gpx version="1.1" creator="MayTrail Studio" xmlns="http://www.topografix.com/GPX/1/1">'
  )
  parts.push('  <trk>')
  parts.push(`    <name>${escapeXml(route.name)}</name>`)
  parts.push(`    <desc>${escapeXml(describeRoute(route, variantName))}</desc>`)
  for (const line of lines) {
    parts.push('    <trkseg>')
    for (const [lng, lat] of line.coordinates) {
      parts.push(`      <trkpt lat="${formatCoord(lat)}" lon="${formatCoord(lng)}"/>`)
    }
    parts.push('    </trkseg>')
  }
  parts.push('  </trk>')
  parts.push('</gpx>')
  return parts.join('\n')
}
