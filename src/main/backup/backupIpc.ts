// IPC резервной копии (ФТ-14). Диалоги выбора файла, запись и восстановление —
// в основном процессе и только после входа по паролю (ФТ-12).

import { app, BrowserWindow, dialog, shell, type IpcMainInvokeEvent } from 'electron'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { IpcChannel, type BackupInfo, type BackupRestoreCandidate, type BackupRestoreResult } from '@shared/ipc'
import { handleProtected } from '../auth/guard'
import { isAreaPrefetchRunning } from '../offline/areaPrefetch'
import { osmStatus } from '../osm/download'
import { getSettings, updateSettings } from '../repository/settings'
import { enforceCacheLimit } from '../tiles/diskCache'
import { BACKUP_EXTENSION, createBackup, currentContents, defaultBackupName, inspectBackup, restoreBackup } from './backup'

const BACKUP_FILTER = { name: 'Резервная копия MayTrail', extensions: [BACKUP_EXTENSION] }

/** Сохранение, выбор и восстановление идут строго по одному. */
let busy = false

/** Файлы копий, которые приложение записало в этом запуске: только их можно показать в папке. */
const written = new Set<string>()

export function registerBackupIpc(): void {
  handleProtected(IpcChannel.BackupSave, event => exclusive(async (): Promise<BackupInfo | null> => {
    const { lastBackupPath } = getSettings()
    const folder = lastBackupPath !== null ? dirname(lastBackupPath) : documentsFolder()
    const result = await showSaveDialog(event, {
      title: 'Сохранить резервную копию',
      defaultPath: join(folder, defaultBackupName()),
      filters: [BACKUP_FILTER]
    })
    if (result.canceled || !result.filePath) return null
    const target = extname(result.filePath) ? result.filePath : `${result.filePath}.${BACKUP_EXTENSION}`
    assertNotWorkingDatabase(target)
    const info = createBackup(target)
    updateSettings({ lastBackupAt: info.createdAt, lastBackupPath: info.path, lastBackupBytes: info.bytes })
    written.add(info.path)
    return info
  }))

  handleProtected(IpcChannel.BackupPick, event => exclusive(async (): Promise<BackupRestoreCandidate | null> => {
    const result = await showOpenDialog(event, {
      title: 'Восстановить из резервной копии',
      filters: [BACKUP_FILTER, { name: 'Все файлы', extensions: ['*'] }],
      properties: ['openFile']
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return { backup: inspectBackup(result.filePaths[0]), current: currentContents() }
  }))

  handleProtected(IpcChannel.BackupRestore, (_event, request) => exclusive(async (): Promise<BackupRestoreResult> => {
    const path = readPath(request)
    // Загрузка района пишет границы района в настройки, которые заменяет копия.
    if (osmStatus().running || isAreaPrefetchRunning()) {
      throw new Error('Идёт загрузка данных OpenStreetMap — дождитесь её окончания или остановите, затем восстановите копию')
    }
    const result = restoreBackup(path, join(app.getPath('userData'), 'backups'))
    written.add(result.safetyCopy)
    // Лимит кэша подложек мог уменьшиться вместе с настройками.
    enforceCacheLimit().catch((error: unknown) => console.error('Вытеснение тайлов после восстановления не удалось:', error))
    return result
  }))

  handleProtected(IpcChannel.BackupReveal, (_event, request): void => {
    const path = readPath(request)
    if (!written.has(path) && path !== getSettings().lastBackupPath) throw new Error('Можно показать только копию, сохранённую приложением')
    shell.showItemInFolder(path)
  })
}

async function exclusive<T>(task: () => Promise<T>): Promise<T> {
  if (busy) throw new Error('Резервная копия уже сохраняется или восстанавливается')
  busy = true
  try {
    return await task()
  } finally {
    busy = false
  }
}

function showSaveDialog(event: IpcMainInvokeEvent, options: Electron.SaveDialogOptions) {
  const window = BrowserWindow.fromWebContents(event.sender)
  return window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options)
}

function showOpenDialog(event: IpcMainInvokeEvent, options: Electron.OpenDialogOptions) {
  const window = BrowserWindow.fromWebContents(event.sender)
  return window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options)
}

function documentsFolder(): string {
  try {
    return app.getPath('documents')
  } catch {
    return homedir()
  }
}

/** Копия поверх открытой рабочей базы испортила бы её. */
function assertNotWorkingDatabase(target: string): void {
  const userData = resolve(app.getPath('userData'))
  if (resolve(dirname(target)) === userData && basename(target).toLowerCase().startsWith('maytrail.sqlite')) {
    throw new Error('Это файл рабочей базы приложения — выберите другое имя или папку')
  }
}

function readPath(request: unknown): string {
  const path = typeof request === 'object' && request !== null ? (request as { path?: unknown }).path : undefined
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('Не выбран файл резервной копии')
  return path
}
