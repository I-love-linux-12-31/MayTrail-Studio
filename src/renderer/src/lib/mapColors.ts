export const LINE_COLORS = [
  { id: 'black', title: 'Чёрный', css: 'var(--line-black)' },
  { id: 'blue', title: 'Синий', css: 'var(--line-blue)' },
  { id: 'green', title: 'Зелёный', css: 'var(--line-green)' },
  { id: 'purple', title: 'Фиолетовый', css: 'var(--line-purple)' }
] as const

export type LineColorId = (typeof LINE_COLORS)[number]['id']

/** Цвет по умолчанию: A — чёрный, B — синий, C — зелёный, D — фиолетовый, дальше по кругу. */
export function defaultLineColor(index: number): LineColorId {
  return LINE_COLORS[index % LINE_COLORS.length].id
}

export function lineColorCss(id: LineColorId): string {
  return LINE_COLORS.find(color => color.id === id)?.css ?? 'var(--line-black)'
}

/**
 * Leaflet рисует линии атрибутами SVG, где var() не работает: значение
 * CSS-переменной берётся из текущей темы.
 */
export function resolveCssColor(css: string): string {
  const match = /^var\((--[\w-]+)\)$/.exec(css)
  if (match === null) return css
  return getComputedStyle(document.documentElement).getPropertyValue(match[1]).trim() || '#141414'
}
