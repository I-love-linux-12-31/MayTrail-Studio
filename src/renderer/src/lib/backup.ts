// Состояние резервной копии для интерфейса (ФТ-14): возраст последней копии,
// напоминание в списке маршрутов, подписи содержимого.

import type { AppSettings, BackupContents } from '@shared/ipc'
import { plural } from './format'

const DAY_MS = 24 * 60 * 60 * 1000

function parseUtc(sqliteUtc: string): Date | null {
  const date = new Date(`${sqliteUtc.replace(' ', 'T')}Z`)
  return Number.isNaN(date.getTime()) ? null : date
}

/** Сколько календарных дней прошло с копии (по местному времени); null — копий не было. */
export function backupAgeDays(lastBackupAt: string | null, now = new Date()): number | null {
  const date = lastBackupAt === null ? null : parseUtc(lastBackupAt)
  if (date === null) return null
  const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
  return Math.max(0, Math.round((day(now) - day(date)) / DAY_MS))
}

/** «сегодня», «вчера», «12 дней назад». */
export function backupAgeText(days: number): string {
  if (days === 0) return 'сегодня'
  if (days === 1) return 'вчера'
  return `${days} ${plural(days, 'день', 'дня', 'дней')} назад`
}

export interface BackupState {
  /** null — копий с этого компьютера ещё не было. */
  ageDays: number | null
  /** Пора сохранить копию: её нет или она старше срока напоминания. */
  overdue: boolean
}

export function backupState(settings: Pick<AppSettings, 'lastBackupAt' | 'backupReminderDays'>, now = new Date()): BackupState {
  const ageDays = backupAgeDays(settings.lastBackupAt, now)
  const remind = settings.backupReminderDays
  return { ageDays, overdue: remind > 0 && (ageDays === null || ageDays >= remind) }
}

/** Дата и время копии: «24.11.2026, 21:07». */
export function formatBackupDate(sqliteUtc: string): string {
  const date = parseUtc(sqliteUtc)
  if (date === null) return sqliteUtc
  return `${date.toLocaleDateString('ru-RU')}, ${date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`
}

/** «2 маршрута в работе · 140 архивных треков». */
export function formatBackupContents({ routes, archiveRoutes }: BackupContents): string {
  const work = `${routes} ${plural(routes, 'маршрут', 'маршрута', 'маршрутов')} в работе`
  const archive = `${archiveRoutes} ${plural(archiveRoutes, 'архивный трек', 'архивных трека', 'архивных треков')}`
  return `${work} · ${archive}`
}

/** Имя файла без папки — и для путей Windows, и для Linux. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}
