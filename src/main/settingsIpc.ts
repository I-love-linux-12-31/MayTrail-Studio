// IPC настроек (ФТ-12, ФТ-13). Renderer работает в песочнице: чтение и запись
// настроек — только через основной процесс и только после входа по паролю.
// Хэш и соль пароля интерфейсу не отдаются; пароль задаётся, меняется и
// отключается отдельными каналами входа (src/main/auth).

import { IpcChannel, type AppSettings, type AppSettingsPatch } from '@shared/ipc'
import type { Settings } from '@shared/model'
import { handleProtected } from './auth/guard'
import { getSettings, updateSettings } from './repository/settings'
import { enforceCacheLimit } from './tiles/diskCache'

/** Границы лимита кэша тайлов, МБ; 0 — кэш не ограничен (ФТ-15). */
const MAX_CACHE_LIMIT_MB = 1_000_000

/** Напоминание о резервной копии — не реже раза в год; 0 — не напоминать (ФТ-14). */
const MAX_BACKUP_REMINDER_DAYS = 365

/** Границы числовых настроек, которые можно менять из интерфейса. */
const NUMBER_LIMITS = {
  // Скорости по типам покрытия, км/ч (ФТ-08, ФТ-13).
  speedAsphalt: { min: 0.5, max: 30, title: 'Скорость по асфальту', unit: 'км/ч' },
  speedGround: { min: 0.5, max: 30, title: 'Скорость по грунту', unit: 'км/ч' },
  speedTrail: { min: 0.5, max: 30, title: 'Скорость по тропе', unit: 'км/ч' },
  speedUnknown: { min: 0.5, max: 30, title: 'Скорость по неизвестному покрытию', unit: 'км/ч' },
  // Допуск привязки к тропам (5.1 ТЗ, по умолчанию 25 м).
  snapToleranceM: { min: 1, max: 200, title: 'Допуск привязки', unit: 'м' },
  // Допуск сопоставления архива: от 10 до 100 м (5.2 ТЗ).
  alignToleranceM: { min: 10, max: 100, title: 'Допуск сопоставления', unit: 'м' }
} as const

type NumberField = keyof typeof NUMBER_LIMITS

export function registerSettingsIpc(): void {
  handleProtected(IpcChannel.SettingsGet, (): AppSettings => toAppSettings(getSettings()))

  handleProtected(IpcChannel.SettingsUpdate, (_event, patch: unknown): AppSettings => {
    const parsed = parseSettingsPatch(patch)
    const updated = updateSettings(parsed)
    // Уменьшение лимита должно вытеснить тайлы сразу, а не при следующей записи
    // (ФТ-15). Вытеснение может занять время — не блокируем ответ.
    if (parsed.tileCacheLimitMb !== undefined) {
      enforceCacheLimit().catch((error: unknown) => {
        console.error('Вытеснение тайлов по новому лимиту не удалось:', error)
      })
    }
    return toAppSettings(updated)
  })
}

/** Убирает из настроек данные пароля: интерфейсу они не нужны (режим входа — в auth:status). */
function toAppSettings(settings: Settings): AppSettings {
  const { passwordHash: _hash, passwordSalt: _salt, passwordDisabled: _disabled, ...rest } = settings
  return rest
}

function parseSettingsPatch(patch: unknown): AppSettingsPatch {
  if (typeof patch !== 'object' || patch === null) {
    throw new Error('Некорректный запрос обновления настроек')
  }
  const source = patch as Record<string, unknown>
  const result: AppSettingsPatch = {}

  // Разрешено менять только перечисленные поля; остальные (в том числе пароль)
  // молча отбрасываются.
  for (const field of Object.keys(NUMBER_LIMITS) as NumberField[]) {
    if (source[field] !== undefined) result[field] = parseNumber(field, source[field])
  }
  if (source.tileCacheLimitMb !== undefined) {
    result.tileCacheLimitMb = parseCacheLimitMb(source.tileCacheLimitMb)
  }
  if (source.suggestResnap !== undefined) {
    if (typeof source.suggestResnap !== 'boolean') throw new Error('Некорректная настройка перепривязки')
    result.suggestResnap = source.suggestResnap
  }
  if (source.autoFallbackOsm !== undefined) {
    if (typeof source.autoFallbackOsm !== 'boolean') {
      throw new Error('Некорректное значение настройки: autoFallbackOsm')
    }
    result.autoFallbackOsm = source.autoFallbackOsm
  }
  if (source.backupReminderDays !== undefined) {
    const days = source.backupReminderDays
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > MAX_BACKUP_REMINDER_DAYS) {
      throw new Error(`Напоминание о копии: целое число дней от 0 до ${MAX_BACKUP_REMINDER_DAYS}`)
    }
    result.backupReminderDays = days
  }
  return result
}

function parseNumber(field: NumberField, value: unknown): number {
  const { min, max, title, unit } = NUMBER_LIMITS[field]
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    const format = (n: number) => String(n).replace('.', ',')
    throw new Error(`${title}: от ${format(min)} до ${format(max)} ${unit}`)
  }
  return value
}

function parseCacheLimitMb(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_CACHE_LIMIT_MB) {
    throw new Error('Лимит кэша должен быть целым числом от 0 до 1 000 000 МБ')
  }
  return value
}
