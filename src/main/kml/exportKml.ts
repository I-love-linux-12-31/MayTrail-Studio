import type { LineString, Route } from '@shared/model'

// Запись KML 2.2 при экспорте маршрута (ФТ-11): файлы открываются в QGIS и
// Google Earth (раздел 11 ТЗ). Название маршрута, год и вариант выносятся в
// <name> и <description>; геометрия — одна <LineString> внутри <Placemark>.
// Внешние зависимости не используются.

/**
 * Строит KML-документ для трека маршрута. variantName — название варианта,
 * из которого собрана геометрия; null, если у варианта нет имени.
 */
export function buildKml(route: Route, variantName: string | null, geometry: LineString): string {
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
  parts.push('      <LineString>')
  // tessellate: линия ложится на рельеф, а не пробивает его под землёй.
  parts.push('        <tessellate>1</tessellate>')
  parts.push(`        <coordinates>${formatCoordinates(geometry)}</coordinates>`)
  parts.push('      </LineString>')
  parts.push('    </Placemark>')
  parts.push('  </Document>')
  parts.push('</kml>')
  return parts.join('\n')
}

/** Строка «Год: N · Вариант: X» — видна в свойствах в QGIS и Google Earth. */
function describeRoute(route: Route, variantName: string | null): string {
  const variantPart = variantName !== null && variantName !== '' ? ` · Вариант: ${variantName}` : ''
  return `Год: ${route.year}${variantPart}`
}

/** Координаты «lon,lat[,alt]» через пробел — порядок KML, в отличие от GPX. */
function formatCoordinates(geometry: LineString): string {
  return geometry.coordinates.map(([lng, lat]) => `${formatCoord(lng)},${formatCoord(lat)}`).join(' ')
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
 * Координата с точностью 7 знаков (около 1 см) без хвостовых нулей: полная
 * точность number даёт шум вида 56.372850000000004.
 */
function formatCoord(value: number): string {
  const fixed = value.toFixed(7).replace(/0+$/, '').replace(/\.$/, '')
  return fixed === '-0' ? '0' : fixed
}
