import { BrowserWindow, dialog } from 'electron'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { IpcChannel, type GpxImportReport, type GpxPickedFile } from '@shared/ipc'
import { handleProtected } from '../auth/guard'
import { importGpxFiles, type GpxSourceFile } from './importGpx'

// IPC импорта GPX (ФТ-09). Renderer работает в песочнице, поэтому диалог выбора
// файлов, чтение с диска и запись в базу выполняются в основном процессе —
// только после входа по паролю (ФТ-12).

const MIN_YEAR = 1900
const MAX_YEAR = 2100

export function registerGpxIpc(): void {
  handleProtected(IpcChannel.GpxPickFiles, async (event): Promise<GpxPickedFile[] | null> => {
    const options: Electron.OpenDialogOptions = {
      title: 'Импорт GPX',
      filters: [{ name: 'Файлы GPX', extensions: ['gpx'] }],
      properties: ['openFile', 'multiSelections']
    }
    const window = BrowserWindow.fromWebContents(event.sender)
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return result.filePaths.map(path => ({ path, name: basename(path) }))
  })

  handleProtected(IpcChannel.GpxImportFiles, async (_event, request: unknown): Promise<GpxImportReport> => {
    const { paths, year } = parseImportRequest(request)
    const sources: GpxSourceFile[] = []
    for (const path of paths) {
      const fileName = basename(path)
      let content: string | null = null
      let readError: string | undefined
      try {
        content = await readFile(path, 'utf8')
      } catch (error) {
        readError = errorCodeOf(error)
      }
      sources.push({ fileName, content, readError })
    }
    return importGpxFiles(sources, year)
  })
}

function parseImportRequest(request: unknown): { paths: string[]; year: number } {
  if (typeof request !== 'object' || request === null) {
    throw new Error('Некорректный запрос импорта')
  }
  const { paths, year } = request as { paths?: unknown; year?: unknown }
  if (!Array.isArray(paths) || paths.length === 0 || !paths.every(item => typeof item === 'string')) {
    throw new Error('Не выбраны файлы для импорта')
  }
  if (typeof year !== 'number' || !Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) {
    throw new Error(`Год должен быть целым числом от ${MIN_YEAR} до ${MAX_YEAR}`)
  }
  const typedPaths = paths.filter((item): item is string => typeof item === 'string')
  for (const path of typedPaths) {
    if (!/\.gpx$/i.test(path)) {
      throw new Error(`Выбран не GPX-файл: ${basename(path)}`)
    }
  }
  return { paths: typedPaths, year }
}

function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    return error.code
  }
  return 'ошибка чтения'
}
