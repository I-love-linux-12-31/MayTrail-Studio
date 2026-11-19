import { BrowserWindow, dialog } from 'electron'
import { readFile, readdir, lstat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { IpcChannel, type GpxDestination, type GpxImportReport, type GpxPickedFile } from '@shared/ipc'
import { parseGpx } from './parseGpx'
import { handleProtected } from '../auth/guard'
import { importGpxFiles, type GpxSourceFile } from './importGpx'

// IPC импорта GPX (ФТ-09). Renderer работает в песочнице, поэтому диалог выбора
// файлов, чтение с диска и запись в базу выполняются в основном процессе —
// только после входа по паролю (ФТ-12).

const MIN_YEAR = 1900
const MAX_YEAR = 2100

export async function inspectGpxPaths(paths: unknown): Promise<GpxPickedFile[]> {
  if (!Array.isArray(paths) || !paths.every(path => typeof path === 'string')) throw new Error('Выберите файлы или папку')
  const pending = [...paths]
  const files = new Set<string>()
  const visited = new Set<string>()
  while (pending.length) {
    const path = pending.pop()!
    if (visited.has(path)) continue
    visited.add(path)
    const info = await lstat(path).catch(() => null)
    if (info?.isDirectory()) {
      for (const entry of await readdir(path, { withFileTypes: true })) {
        if (entry.isDirectory() || (entry.isFile() && /\.gpx$/i.test(entry.name))) pending.push(join(path, entry.name))
      }
    } else if (/\.gpx$/i.test(path)) files.add(path)
  }
  const result: GpxPickedFile[] = []
  for (const path of [...files].sort()) {
    let trackYear: number | null = null
    try {
      const parsed = parseGpx(await readFile(path, 'utf8'))
      trackYear = parsed.entities.find(e => e.year !== null)?.year ?? parsed.metadataYear
    } catch {
      // Файл остаётся в списке: причина ошибки войдёт в отчёт импорта.
    }
    result.push({ path, name: basename(path), trackYear })
  }
  return result
}

export function registerGpxIpc(): void {
  handleProtected(IpcChannel.GpxPickFiles, async (event, folder): Promise<GpxPickedFile[] | null> => {
    const options: Electron.OpenDialogOptions = {
      title: 'Импорт GPX',
      filters: folder ? undefined : [{ name: 'Файлы GPX', extensions: ['gpx'] }],
      properties: folder ? ['openDirectory'] : ['openFile', 'multiSelections']
    }
    const window = BrowserWindow.fromWebContents(event.sender)
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    if (result.canceled || result.filePaths.length === 0) return null
    return inspectGpxPaths(result.filePaths)
  })

  handleProtected(IpcChannel.GpxInspect, (_event, paths) => inspectGpxPaths(paths))
  handleProtected(IpcChannel.GpxSaveReport, async (event, text) => {
    if (typeof text !== 'string' || !text.trim()) throw new Error('Пустой отчёт')
    const window = BrowserWindow.fromWebContents(event.sender)
    const options = { title: 'Сохранить отчёт импорта', defaultPath: 'Отчёт импорта GPX.txt',
      filters: [{ name: 'Текстовый файл', extensions: ['txt'] }] }
    const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return false
    await writeFile(result.filePath, text, 'utf8')
    return true
  })

  handleProtected(IpcChannel.GpxImportFiles, async (_event, request: unknown): Promise<GpxImportReport> => {
    const { paths, year, destination } = parseImportRequest(request)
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
    return importGpxFiles(sources, year, destination)
  })
}

function parseImportRequest(request: unknown): { paths: string[]; year: number; destination: GpxDestination } {
  if (typeof request !== 'object' || request === null) {
    throw new Error('Некорректный запрос импорта')
  }
  const { paths, year, destination = 'archive' } = request as { paths?: unknown; year?: unknown; destination?: unknown }
  if (destination !== 'archive' && destination !== 'work') throw new Error('Неизвестное назначение импорта')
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
  return { paths: typedPaths, year, destination }
}

function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    return error.code
  }
  return 'ошибка чтения'
}
