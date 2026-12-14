// Форматирование чисел, длин, времени и дат для интерфейса (русская локаль).

const NUMBER_1 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const NUMBER_3 = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 3, maximumFractionDigits: 3 })

/** Километры с одним знаком после запятой: 32 400 м → «32,4». Покрытия, узлы. */
export function formatKm(meters: number): string {
  return NUMBER_1.format(meters / 1000)
}

/** Длина маршрута и участков (варианта, архивного трека) — до метра: 32 418 м → «32,418». */
export function formatRouteKm(meters: number): string {
  return NUMBER_3.format(meters / 1000)
}

/** Время в пути: часы → «7:27». */
export function formatDuration(hours: number): string {
  if (!Number.isFinite(hours) || hours < 0) return '—'
  const totalMinutes = Math.round(hours * 60)
  const h = Math.floor(totalMinutes / 60)
  const m = totalMinutes % 60
  return `${h}:${String(m).padStart(2, '0')}`
}

/** Скорость: 4.5 → «4,5». */
export function formatSpeed(kmh: number): string {
  return kmh.toLocaleString('ru-RU', { maximumFractionDigits: 1 })
}

/** Размер: Б, КБ, МБ, ГБ. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} КБ`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} МБ`
  return `${(mb / 1024).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} ГБ`
}

/** Склонение: plural(3, 'трек', 'трека', 'треков') → «трека». */
export function plural(n: number, one: string, few: string, many: string): string {
  const mod100 = Math.abs(n) % 100
  const mod10 = mod100 % 10
  if (mod100 >= 11 && mod100 <= 14) return many
  if (mod10 === 1) return one
  if (mod10 >= 2 && mod10 <= 4) return few
  return many
}

/**
 * Дата изменения из SQLite (`datetime('now')` — UTC без зоны): «сегодня, 23:08»,
 * «вчера, 09:15» или «12.10.2026».
 */
export function formatUpdatedAt(sqliteUtc: string): string {
  const date = new Date(`${sqliteUtc.replace(' ', 'T')}Z`)
  if (Number.isNaN(date.getTime())) return sqliteUtc
  const time = date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
  const today = new Date()
  const yesterday = new Date()
  yesterday.setDate(today.getDate() - 1)
  if (date.toDateString() === today.toDateString()) return `сегодня, ${time}`
  if (date.toDateString() === yesterday.toDateString()) return `вчера, ${time}`
  return date.toLocaleDateString('ru-RU')
}

export { variantLetter } from '@shared/exportNames'

/** Текст ошибки IPC без служебного префикса Electron. */
export function describeError(reason: unknown): string {
  const text = reason instanceof Error ? reason.message : String(reason)
  return text.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}
