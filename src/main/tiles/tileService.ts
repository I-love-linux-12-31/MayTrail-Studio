// Оркестратор тайлов (ФТ-01, ФТ-15): единственное место, знающее порядок
// источников. Сначала дисковый кэш, затем удалённые провайдеры по порядку
// списка; всё загруженное попадает в кэш с вытеснением по лимиту настроек.
// Потребитель (IPC) получает готовый TileResult и не знает, откуда тайл.
// Одинаковые параллельные запросы схлопываются в один поход по сети.

import { net } from 'electron'
import type { TileResult } from '@shared/ipc'
import { diskCacheStore, diskTileCache } from './diskCache'
import { remoteTileProvider } from './remoteProvider'
import { RemoteTileError, type TilePayload, type TileProvider, type TileRequest } from './provider'

// Новый источник тайлов добавляется сюда: реализация TileProvider и одна
// строка в списке (см. docs/TILES.md). Кэш в списке не участвует — он всегда
// проверяется первым и принимает записи после удалённых провайдеров.
const remoteProviders: readonly TileProvider[] = [remoteTileProvider]

const inFlight = new Map<string, Promise<TileResult>>()

export function getTile(request: TileRequest): Promise<TileResult> {
  const key = `${request.layer}/${request.z}/${request.x}/${request.y}`
  const pending = inFlight.get(key)
  if (pending !== undefined) return pending

  const promise = loadTile(request).finally(() => {
    inFlight.delete(key)
  })
  inFlight.set(key, promise)
  return promise
}

async function loadTile(request: TileRequest): Promise<TileResult> {
  const cached = await diskTileCache.getTile(request)
  if (cached !== null) return { ok: true, data: cached.data, ext: cached.ext, fromCache: true }

  if (!net.isOnline()) return { ok: false, reason: 'offline' }

  for (const provider of remoteProviders) {
    if (!provider.layers.includes(request.layer)) continue

    let payload: TilePayload | null
    try {
      payload = await provider.getTile(request)
    } catch (error) {
      // Сбой сети у спутника — сигнал для переключения на OSM (5.3 ТЗ);
      // нестандартные ошибки провайдера приравниваем к промаху.
      if (!net.isOnline()) return { ok: false, reason: 'offline' }
      if (error instanceof RemoteTileError) return { ok: false, reason: 'network', message: error.message }
      return { ok: false, reason: 'miss' }
    }
    if (payload === null) continue

    await diskCacheStore.store(request, payload)
    await diskCacheStore.enforceLimit(request)
    return { ok: true, data: payload.data, ext: payload.ext, fromCache: false }
  }

  return { ok: false, reason: 'miss' }
}

/** Итог заблаговременной загрузки одного тайла. */
export type TilePrefetchOutcome =
  | { kind: 'downloaded'; bytes: number }
  | { kind: 'cached' }
  | { kind: 'missing' }
  | { kind: 'offline' }
  | { kind: 'failed'; message: string }

/**
 * Тайл для работы без интернета: сохранённый не читается и не скачивается
 * повторно, остальные идут обычным путём getTile — с записью в кэш и
 * вытеснением по лимиту.
 */
export async function prefetchTile(request: TileRequest): Promise<TilePrefetchOutcome> {
  if (await diskCacheStore.has(request)) return { kind: 'cached' }
  const result = await getTile(request)
  if (result.ok) return result.fromCache ? { kind: 'cached' } : { kind: 'downloaded', bytes: result.data.length }
  if (result.reason === 'offline') return { kind: 'offline' }
  if (result.reason === 'network') return { kind: 'failed', message: result.message ?? 'сервер не отвечает' }
  return { kind: 'missing' }
}
