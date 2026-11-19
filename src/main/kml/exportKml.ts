import type { LineString, Route } from '@shared/model'
import { describeRoute, escapeXml, formatCoord } from '../exportXml'

// Запись KML 2.2 при экспорте маршрута (ФТ-11): файлы открываются в QGIS и
// Google Earth (раздел 11 ТЗ). Название маршрута, год и вариант выносятся в
// <name> и <description>; линии одного варианта входят в один <Placemark>.
// Внешние зависимости не используются.

/**
 * Строит KML-документ для трека маршрута. variantName — название варианта,
 * из которого собрана геометрия; null, если у варианта нет имени.
 */
export function buildKml(route: Route, variantName: string | null, geometry: LineString | LineString[]): string {
  const lines = Array.isArray(geometry) ? geometry : [geometry]
  const parts: string[] = []
  parts.push('<?xml version="1.0" encoding="UTF-8"?>')
  parts.push('<kml xmlns="http://www.opengis.net/kml/2.2">')
  parts.push('  <Document>')
  // Имя документа дублирует трек: у файла должно быть понятное название само по себе.
  parts.push(`    <name>${escapeXml(route.name)}</name>`)
  parts.push(`    <description>${escapeXml(describeRoute(route, variantName))}</description>`)
  parts.push('    <Placemark>')
  parts.push(`      <name>${escapeXml(route.name)}</name>`)
  parts.push(`      <description>${escapeXml(describeRoute(route, variantName))}</description>`)
  if (lines.length > 1) parts.push('      <MultiGeometry>')
  for (const line of lines) {
    parts.push('      <LineString>')
    parts.push('        <tessellate>1</tessellate>')
    const coords = line.coordinates.map(([lng, lat]) => `${formatCoord(lng)},${formatCoord(lat)}`).join(' ')
    parts.push(`        <coordinates>${coords}</coordinates>`)
    parts.push('      </LineString>')
  }
  if (lines.length > 1) parts.push('      </MultiGeometry>')
  parts.push('    </Placemark>')
  parts.push('  </Document>')
  parts.push('</kml>')
  return parts.join('\n')
}
