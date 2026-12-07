import { BrowserWindow, dialog } from 'electron'
import { writeFile } from 'node:fs/promises'
import {
  IpcChannel,
  type RouteDetails,
  type RouteExportFormat,
  type RouteExportResult,
  type RouteSummary,
  type RouteTrack
} from '@shared/ipc'
import type { LineString, Route, Segment } from '@shared/model'
import { getRoute, getSegment, listRoutes, listSegmentsByRoute, listVariantSegments, reversedSegmentIds, listVariantsByRoute } from './repository'
import { handleProtected } from './auth/guard'
import { exportContent, exportVariants } from './variantExport'
import { variantLines } from '@shared/variantPath'
import { variantLetter } from '@shared/exportNames'
import { prefetchRouteRoads } from './osm/prefetch'
import { openRouteEditor, recordRouteEdit, replayRouteEdit } from './routeHistory'
import { manageRoute, manageVariant } from './routeManagement'
import { deleteEditorNode, previewNodeDeletion } from './nodeDeletion'
import { moveEditorNode } from './routeTopology'
import { editRouteSegment } from './segmentEditing'
import { createEmptyRoute, writeDrawnLine } from './routeDrawing'
import { readArchiveTrack, readWorkingRoute, saveArchiveEdits, saveRouteEdits, shiftArchiveTrack, splitCompareSegment } from './archiveShift'
import { getRouteDetails, getRouteSummaries } from './routeOverview'

// IPC списка маршрутов и экспорта (ФТ-09 показ архива, ФТ-11). Renderer
// работает в песочнице: чтение базы, диалог сохранения и запись файла
// выполняются в основном процессе — только после входа по паролю (ФТ-12).

/** Геометрия маршрута, собранная из вариантов и участков. */
interface RouteGeometry {
  /** Название варианта, из которого собрана линия; null — вариант не выбран. */
  variantName: string | null
  /** Непрерывные части выбранного трека. */
  lines: LineString[]
}

export function registerRoutesIpc(): void {
  handleProtected(IpcChannel.RoutesCreate, (_event, request) => createEmptyRoute(request))
  handleProtected(IpcChannel.RoutesOpenEditor, (_event, request) => {
    const details = openRouteEditor(parseRouteId(request))
    prefetchRouteRoads(details)
    return details
  })
  handleProtected(IpcChannel.RoutesDrawLine, (_event, request) => {
    let drawnVariantId: number
    const details = recordRouteEdit(parseRouteId(request), () => { drawnVariantId = writeDrawnLine(request).variantId })
    prefetchRouteRoads(details, false)
    return { ...details, drawnVariantId: drawnVariantId! }
  })
  handleProtected(IpcChannel.RoutesManage, (_event, request) =>
    manageRoute(parseRouteId(request), request as Record<string, unknown>))
  handleProtected(IpcChannel.RoutesVariant, (_event, request) => {
    const routeId = parseRouteId(request)
    return recordRouteEdit(routeId, () => manageVariant(routeId, request as Record<string, unknown>))
  })
  handleProtected(IpcChannel.RoutesPreviewDeleteNode, (_event, request) =>
    previewNodeDeletion(parseRouteId(request), request as Record<string, unknown>))
  handleProtected(IpcChannel.RoutesDeleteNode, (_event, request) => {
    const routeId = parseRouteId(request)
    return recordRouteEdit(routeId, () => deleteEditorNode(routeId, request as Record<string, unknown>))
  })
  handleProtected(IpcChannel.RoutesMoveNode, (_event, request) => {
    const routeId = parseRouteId(request)
    return recordRouteEdit(routeId, () => moveEditorNode(routeId, request as Record<string, unknown>))
  })
  handleProtected(IpcChannel.RoutesEditSegment, (_event, request) => {
    const routeId = parseRouteId(request)
    return editRouteSegment(routeId, request as Record<string, unknown>)
  })
  handleProtected(IpcChannel.RoutesHistory, (_event, request) => {
    const routeId = parseRouteId(request)
    const { direction, id } = request as Record<string, unknown>
    return replayRouteEdit(routeId, direction, id)
  })

  handleProtected(IpcChannel.RoutesList, (): Route[] => listRoutes(true))

  handleProtected(IpcChannel.RoutesOverview, (): RouteSummary[] => getRouteSummaries())

  handleProtected(IpcChannel.RoutesDetails, (_event, request: unknown): RouteDetails => {
    return getRouteDetails(parseRouteId(request))
  })

  handleProtected(IpcChannel.ArchiveTrack, (_event, request) => readArchiveTrack(parseRouteId(request)))
  handleProtected(IpcChannel.ArchiveSave, (_event, request) => {
    const id = parseRouteId(request)
    const { version, edits } = request as Record<string, unknown>
    return saveArchiveEdits(id, version, edits)
  })
  handleProtected(IpcChannel.CompareRoute, (_event, request) => readWorkingRoute(parseRouteId(request)))
  handleProtected(IpcChannel.CompareRouteSave, (_event, request) => {
    const id = parseRouteId(request)
    const { version, edits, confirmedVariantId } = request as Record<string, unknown>
    return saveRouteEdits(id, version, edits, confirmedVariantId)
  })
  handleProtected(IpcChannel.CompareSplit, (_event, request) =>
    splitCompareSegment(parseRouteId(request), request as Record<string, unknown>))
  handleProtected(IpcChannel.ArchiveShift, (_event, request) => {
    const id = parseRouteId(request)
    const { version, offset } = request as Record<string, unknown>
    return shiftArchiveTrack(id, version, offset)
  })

  handleProtected(IpcChannel.RoutesTrack, (_event, request: unknown): RouteTrack => {
    const routeId = parseRouteId(request)
    const lines = getRouteGeometry(routeId).lines
    return { routeId, lines }
  })

  handleProtected(IpcChannel.RoutesExportFolder, async event => {
    const options: Electron.OpenDialogOptions = { title: 'Папка для экспорта', properties: ['openDirectory', 'createDirectory'] }
    const window = BrowserWindow.fromWebContents(event.sender)
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : result.filePaths[0] ?? null
  })
  handleProtected(IpcChannel.RoutesExportVariants, (_event, request) => exportVariants(request))

  handleProtected(IpcChannel.RoutesExport, async (event, request: unknown): Promise<RouteExportResult> => {
    const routeId = parseRouteId(request)
    const route = getRoute(routeId)
    if (!route) throw new Error(`Маршрут не найден: ${routeId}`)
    const { variantName, lines } = getRouteGeometry(routeId)
    if (lines.length === 0) {
      throw new Error('У маршрута нет участков с геометрией — экспортировать нечего')
    }

    const targetPath = await askSavePath(event.sender, route)
    if (targetPath === null) return { path: null }

    const format = formatOfPath(targetPath)
    await writeFile(targetPath, exportContent(format, route, variantName, lines))
    return { path: targetPath }
  })
}

/**
 * Геометрия маршрута для показа и экспорта: упорядоченные участки одного
 * варианта. Выбирается утверждённый вариант; иначе — первый по id. Если
 * вариантов нет, участки берутся все подряд по id (маршрут без вариантов —
 * нештатная ситуация для редактора, но записи из будущих версий не должны
 * пропадать из списка).
 */
function getRouteGeometry(routeId: number): RouteGeometry {
  const variants = listVariantsByRoute(routeId)
  const variant = variants.find(item => item.status === 'approved') ?? variants[0]
  if (variant !== undefined) {
    const links = listVariantSegments(variant.id)
    const segments = links
      .map(link => getSegment(link.segmentId))
      .filter((item): item is Segment => item !== undefined)
    return { variantName: variant.name || `Вариант ${variantLetter(variants.indexOf(variant))}`, lines: variantLines(segments, reversedSegmentIds(links)) }
  }
  return { variantName: null, lines: variantLines(listSegmentsByRoute(routeId)) }
}

function parseRouteId(request: unknown): number {
  if (typeof request !== 'object' || request === null) {
    throw new Error('Некорректный запрос маршрута')
  }
  const routeId = (request as { routeId?: unknown }).routeId
  if (typeof routeId !== 'number' || !Number.isInteger(routeId) || routeId <= 0) {
    throw new Error('Некорректный идентификатор маршрута')
  }
  return routeId
}

const FORMAT_BY_EXTENSION: Record<string, RouteExportFormat> = {
  gpx: 'gpx',
  kml: 'kml',
  kmz: 'kmz'
}

/** Формат берётся из расширения выбранного файла — как решит пользователь. */
function formatOfPath(path: string): RouteExportFormat {
  const extension = path.split('.').pop()?.toLowerCase() ?? ''
  const format = FORMAT_BY_EXTENSION[extension]
  if (format === undefined) {
    throw new Error('Файл экспорта должен иметь расширение .gpx, .kml или .kmz')
  }
  return format
}

/** Диалог сохранения с именем «Название - Год.gpx»; null — выбор отменён. */
async function askSavePath(sender: Electron.WebContents, route: Route): Promise<string | null> {
  const options: Electron.SaveDialogOptions = {
    title: 'Экспорт маршрута',
    defaultPath: `${sanitizeFileName(route.name)} - ${route.year}.gpx`,
    filters: [
      { name: 'Файлы GPX', extensions: ['gpx'] },
      { name: 'Файлы KML', extensions: ['kml'] },
      { name: 'Файлы KMZ', extensions: ['kmz'] }
    ]
  }
  const window = BrowserWindow.fromWebContents(sender)
  const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options)
  return result.canceled || result.filePath === undefined || result.filePath === '' ? null : result.filePath
}

/** Заменяет символы, запрещённые в именах файлов Windows и Linux. */
function sanitizeFileName(name: string): string {
  const safe = name.replace(/[/\\:*?"<>|]/g, '_').trim()
  return safe !== '' ? safe : 'маршрут'
}
