// IPC настроек (ФТ-12, ФТ-13). Renderer работает в песочнице: чтение и запись
// настроек — только через основной процесс. Через IPC разрешено менять не всё:
// пароль (ФТ-12) и прочие служебные поля сюда не пускаем.

import { ipcMain } from 'electron'
import { IpcChannel } from '@shared/ipc'
import type { Settings } from '@shared/model'
import { getSettings, updateSettings, type SettingsPatch } from './repository/settings'

/** Поля, которые renderer может менять; остальные молча отбрасываются. */
const EDITABLE_FIELDS: readonly (keyof Settings)[] = ['yandexApiKey']

/** Максимальная длина строкового значения — защита от случайного мусора. */
const MAX_STRING_LENGTH = 512

export function registerSettingsIpc(): void {
  ipcMain.handle(IpcChannel.SettingsGet, (): Settings => getSettings())

  ipcMain.handle(IpcChannel.SettingsUpdate, (_event, patch: unknown): Settings => {
    return updateSettings(parseSettingsPatch(patch))
  })
}

function parseSettingsPatch(patch: unknown): SettingsPatch {
  if (typeof patch !== 'object' || patch === null) {
    throw new Error('Некорректный запрос обновления настроек')
  }
  const result: SettingsPatch = {}
  for (const [key, value] of Object.entries(patch)) {
    if (!EDITABLE_FIELDS.includes(key as keyof Settings)) continue
    if (typeof value !== 'string' || value.length > MAX_STRING_LENGTH) {
      throw new Error(`Некорректное значение настройки: ${key}`)
    }
    result[key as keyof SettingsPatch] = value
  }
  return result
}
