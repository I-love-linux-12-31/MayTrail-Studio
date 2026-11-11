// IPC тайлов подложек (ФТ-01, ФТ-15). Renderer работает в песочнице: байты
// тайла приходят только отсюда (структурированный клон превращает Buffer в
// Uint8Array), сетевых запросов из интерфейса нет вовсе (ТЗ, Р-9).

import { ipcMain } from 'electron'
import { IpcChannel, type TileResult } from '@shared/ipc'
import { TILE_LAYERS, type TileLayer } from '@shared/model'
import type { TileRequest } from './provider'
import { getTile } from './tileService'

/** Верхняя граница зума запросов — запас сверх maxZoom реестра слоёв. */
const MAX_ZOOM = 22

export function registerTilesIpc(): void {
  ipcMain.handle(IpcChannel.TilesGet, async (_event, request: unknown): Promise<TileResult> => {
    return getTile(parseTileRequest(request))
  })
}

function parseTileRequest(request: unknown): TileRequest {
  if (typeof request !== 'object' || request === null) {
    throw new Error('Некорректный запрос тайла')
  }
  const { layer, z, x, y } = request as { layer?: unknown; z?: unknown; x?: unknown; y?: unknown }

  if (typeof layer !== 'string' || !TILE_LAYERS.includes(layer as TileLayer)) {
    throw new Error(`Неизвестный слой подложки: ${String(layer)}`)
  }
  const zoom = readCoordinate('z', z)
  const xCoord = readCoordinate('x', x)
  const yCoord = readCoordinate('y', y)

  const span = 2 ** zoom
  if (zoom > MAX_ZOOM || xCoord >= span || yCoord >= span) {
    throw new Error(`Тайл ${layer}/${zoom}/${xCoord}/${yCoord} вне допустимого диапазона`)
  }
  return { layer: layer as TileLayer, z: zoom, x: xCoord, y: yCoord }
}

function readCoordinate(name: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`Координата тайла ${name} должна быть целым неотрицательным числом`)
  }
  return value
}
