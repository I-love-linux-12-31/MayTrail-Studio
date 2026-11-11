// IPC настроек (ФТ-12, ФТ-13). Renderer работает в песочнице: чтение и запись
// настроек — только через основной процесс. Через IPC разрешено менять не всё:
// пароль (ФТ-12) и прочие служебные поля сюда не пускаем.

import { ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc'
import type { Settings } from '@shared/model'
import { getSettings, updateSettings, type SettingsPatch } from './repository/settings'
import { enforceCacheLimit } from './tiles/diskCache'

/** Границы лимита кэша тайлов, МБ; 0 — кэш не ограничен (ФТ-15). */
const MAX_CACHE_LIMIT_MB = 1_000_000

export function registerSettingsIpc(): void {
  ipcMain.handle(IpcChannel.SettingsGet, (): Settings => getSettings())

  ipcMain.handle(IpcChannel.SettingsUpdate, (_event, patch: unknown): Settings => {
    const parsed = parseSettingsPatch(patch)
    const updated = updateSettings(parsed)
    // Уменьшение лимита должно вытеснить тайлы сразу, а не при следующей записи
    // (ФТ-15). Вытеснение может занять время — не блокируем ответ.
    if (parsed.tileCacheLimitMb !== undefined) {
      enforceCacheLimit().catch((error: unknown) => {
        console.error('Вытеснение тайлов по новому лимиту не удалось:', error)
      })
    }
    return updated
  })
}

function parseSettingsPatch(patch: unknown): SettingsPatch {
  if (typeof patch !== 'object' || patch === null) {
    throw new Error('Некорректный запрос обновления настроек')
  }
  const source = patch as Record<string, unknown>
  const result: SettingsPatch = {}

  // Разрешено менять только перечисленные поля; остальные молча отбрасываются.
  if (source.tileCacheLimitMb !== undefined) {
    result.tileCacheLimitMb = parseCacheLimitMb(source.tileCacheLimitMb)
  }
  if (source.autoFallbackOsm !== undefined) {
    if (typeof source.autoFallbackOsm !== 'boolean') {
      throw new Error('Некорректное значение настройки: autoFallbackOsm')
    }
    result.autoFallbackOsm = source.autoFallbackOsm
  }
  return result
}

function parseCacheLimitMb(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_CACHE_LIMIT_MB) {
    throw new Error('Лимит кэша должен быть целым числом от 0 до 1 000 000 МБ')
  }
  return value
}
