import { ipcMain } from 'electron'
import { IpcChannel, type MapRoute } from '@shared/ipc'
import { deleteRoute, getRoute, listRoutes, listSegmentsByRoute } from './repository/route'
import { listVariantSegments, listVariantsByRoute } from './repository/variant'

export function registerRouteIpc(): void {
  ipcMain.handle(IpcChannel.ListRoutes, () => listRoutes(true))
  ipcMain.handle(IpcChannel.LoadRoute, (_event, id: unknown) => loadRoute(readRouteId(id)))
  ipcMain.handle(IpcChannel.DeleteRoute, (_event, id: unknown) => deleteRoute(readRouteId(id)))
}

function readRouteId(id: unknown): number {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) {
    throw new Error('Некорректный идентификатор маршрута.')
  }
  return id
}

function loadRoute(id: number): MapRoute {
  const route = getRoute(id)
  if (!route) throw new Error('Маршрут не найден.')

  const segments = listSegmentsByRoute(id)
  const segmentsById = new Map(segments.map(segment => [segment.id, segment]))
  const variants = listVariantsByRoute(id).sort(
    (left, right) => Number(right.status === 'approved') - Number(left.status === 'approved')
  )
  const { name, year } = route

  for (const variant of variants) {
    const lines = listVariantSegments(variant.id).flatMap(({ segmentId }) => {
      const segment = segmentsById.get(segmentId)
      return segment ? [segment.geometry.coordinates] : []
    })
    if (lines.length > 0) return { id, name, year, lines }
  }

  if (segments.length === 0) throw new Error('У маршрута пока нет участков для отображения.')
  return { id, name, year, lines: segments.map(segment => segment.geometry.coordinates) }
}
