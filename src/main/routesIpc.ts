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
import type { LineString, Position, Route, Segment } from '@shared/model'
import { getRoute, getSegment, listRoutes, listSegmentsByRoute, listVariantSegments, listVariantsByRoute } from './repository'
import { handleProtected } from './auth/guard'
import { exportContent, exportVariants } from './variantExport'
import { variantLines } from '@shared/variantPath'
import { variantLetter } from '@shared/exportNames'
import { openRouteEditor, recordRouteEdit, replayRouteEdit } from './routeHistory'
import { manageRoute, manageVariant } from './routeManagement'
import { moveEditorNode } from './routeTopology'
import { editRouteSegment } from './segmentEditing'
import { createEmptyRoute, drawRouteLine } from './routeDrawing'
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
  handleProtected(IpcChannel.RoutesOpenEditor, (_event, request) => openRouteEditor(parseRouteId(request)))
  handleProtected(IpcChannel.RoutesDrawLine, (_event, request) =>
    recordRouteEdit(parseRouteId(request), () => drawRouteLine(request)))
  handleProtected(IpcChannel.RoutesManage, (_event, request) =>
    manageRoute(parseRouteId(request), request as Record<string, unknown>))
  handleProtected(IpcChannel.RoutesVariant, (_event, request) => {
    const routeId = parseRouteId(request)
    return recordRouteEdit(routeId, () => manageVariant(routeId, request as Record<string, unknown>))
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

  handleProtected(IpcChannel.RoutesTrack, (_event, request: unknown): RouteTrack => {
    const routeId = parseRouteId(request)
    const lines = getRouteGeometry(routeId).lines
    return { routeId, geometry: lines.length ? { type: 'LineString', coordinates: lines.flatMap(line => line.coordinates) } : null }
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
    const segmentIds = listVariantSegments(variant.id).map(link => link.segmentId)
    const segments = segmentIds
      .map(id => getSegment(id))
      .filter((item): item is Segment => item !== undefined)
    return { variantName: variant.name || `Вариант ${variantLetter(variants.indexOf(variant))}`, lines: variantLines(segments) }
  }
  const geometry = joinSegments(listSegmentsByRoute(routeId))
  return { variantName: null, lines: geometry ? [geometry] : [] }
}

/**
 * Склеивает участки в одну линию; стыковая точка двух соседних участков
 * добавляется один раз.
 */
function joinSegments(segments: readonly Segment[]): LineString | null {
  const coordinates: Position[] = []
  for (const segment of segments) {
    for (const point of segment.geometry.coordinates) {
      const previous = coordinates[coordinates.length - 1]
      if (previous !== undefined && previous[0] === point[0] && previous[1] === point[1]) continue
      coordinates.push(point)
    }
  }
  return coordinates.length >= 2 ? { type: 'LineString', coordinates } : null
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
