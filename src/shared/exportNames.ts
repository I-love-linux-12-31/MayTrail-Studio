import type { Route } from './model'
import type { RouteExportFormat } from './ipc'

export function variantLetter(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1)
}

export function exportFileName(route: Route, letter: string, title: string, format: RouteExportFormat): string {
  const initials = route.name.split(/\s+/u).filter(word => /^\p{L}/u.test(word))
    .map(word => Array.from(word)[0].toUpperCase()).join('')
  const prefix = Array.from(initials || 'Маршрут').slice(0, 12).join('')
  const safeTitle = title.trim().replace(/\s+/gu, '-').replace(/[\p{Cc}/\\:*?"<>|]/gu, '_')
  // Оставляем место под год, букву и расширение в пределах 255 байт имени файла.
  return `${prefix}-${route.year}_${letter}_${Array.from(safeTitle).slice(0, 45).join('')}.${format}`
}
