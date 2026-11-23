import type { Route } from '@shared/model'

export function describeRoute(route: Route, variantName: string | null): string {
  const variant = variantName ? ` · Вариант: ${variantName}` : ''
  return `Год: ${route.year}${variant} · © участники OpenStreetMap (ODbL), https://www.openstreetmap.org/copyright`
}

export function escapeXml(value: string): string {
  // В XML 1.0 управляющие символы и одиночные суррогаты недопустимы даже в тексте.
  const text = value.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '�')
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;')
}

export function formatCoord(value: number): string {
  const fixed = value.toFixed(7).replace(/0+$/, '').replace(/\.$/, '')
  return fixed === '-0' ? '0' : fixed
}
