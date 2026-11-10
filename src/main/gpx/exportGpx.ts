import type { LineString, Route } from '@shared/model'

// Запись GPX 1.1 при экспорте маршрута (ФТ-11). В файле сохраняются название
// маршрута, год и вариант — «название, год и вариант видны в свойствах трека»:
// название в <name>, год и вариант в <desc>. Геометрия выгружается как один
// <trk> с одной <trkseg>; внешние зависимости не используются.

/**
 * Строит GPX-документ для трека маршрута. variantName — название варианта,
 * из которого собрана геометрия; null, если у варианта нет имени.
 */
export function buildGpx(route: Route, variantName: string | null, geometry: LineString): string {
  const parts: string[] = []
  parts.push('<?xml version="1.0" encoding="UTF-8"?>')
  parts.push(
    '<gpx version="1.1" creator="MayTrail Studio" xmlns="http://www.topografix.com/GPX/1/1">'
  )
  parts.push('  <trk>')
  parts.push(`    <name>${escapeXml(route.name)}</name>`)
  parts.push(`    <desc>${escapeXml(describeRoute(route, variantName))}</desc>`)
  parts.push('    <trkseg>')
  for (const [lng, lat] of geometry.coordinates) {
    parts.push(`      <trkpt lat="${formatCoord(lat)}" lon="${formatCoord(lng)}"/>`)
  }
  parts.push('    </trkseg>')
  parts.push('  </trk>')
  parts.push('</gpx>')
  return parts.join('\n')
}

/** Строка «Год: N · Вариант: X» — видна в свойствах трека в QGIS и Google Earth. */
function describeRoute(route: Route, variantName: string | null): string {
  const variantPart = variantName !== null && variantName !== '' ? ` · Вариант: ${variantName}` : ''
  return `Год: ${route.year}${variantPart}`
}

/** Экранирует текст для XML-элементов и атрибутов. */
function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

/**
 * Координата с точностью 7 знаков (около 1 см) без хвостовых нулей:
 * GPX-источники обычно хранят 6–7 знаков, полная точность number даёт шум
 * вида 56.372850000000004.
 */
function formatCoord(value: number): string {
  const fixed = value.toFixed(7).replace(/0+$/, '').replace(/\.$/, '')
  return fixed === '-0' ? '0' : fixed
}
