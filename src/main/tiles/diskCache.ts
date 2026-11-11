// Кэш тайлов на диске (ФТ-15): файлы в <userData>/tiles/<layer>/<z>/<x>/<y>.<ext>,
// метаданные для LRU-вытеснения — в таблице tile (src/main/repository/tile.ts).
// Реализует TileProvider для чтения; запись и вытеснение по лимиту из настроек
// (tile_cache_limit_mb) выполняет TileService после загрузки с удалённого
// провайдера. В резервную копию приложения тайлы не входят.

import { app } from 'electron'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { TILE_LAYERS, type Tile as TileRow } from '@shared/model'
import { tileLayerDef } from '@shared/tileLayers'
import { getSettings } from '../repository/settings'
import { deleteTile, getTile as getTileRow, listTilesForEviction, putTile, touchTile, totalTileBytes } from '../repository/tile'
import type { TilePayload, TileProvider, TileRequest } from './provider'

/** Сколько кандидатов на вытеснение брать из базы за одну итерацию. */
const EVICT_BATCH = 64

function cacheRoot(): string {
  return join(app.getPath('userData'), 'tiles')
}

function tilePath(layer: string, z: number, x: number, y: number, ext: string): string {
  return join(cacheRoot(), layer, String(z), String(x), `${y}.${ext}`)
}

function isSameTile(row: TileRow, request: TileRequest): boolean {
  return (
    row.layer === request.layer && row.z === request.z && row.x === request.x && row.y === request.y
  )
}

/** Чтение из кэша: файл есть — обновляем accessed_at и отдаём байты. */
async function readTile(request: TileRequest): Promise<TilePayload | null> {
  const ext = tileLayerDef(request.layer).ext
  let data: Buffer
  try {
    data = await readFile(tilePath(request.layer, request.z, request.x, request.y, ext))
  } catch {
    // Файла нет. Строка без файла — мусор после сбоя или смены формата,
    // убираем, чтобы она не занимала лимит (ФТ-15).
    if (getTileRow(request.layer, request.z, request.x, request.y) !== undefined) {
      deleteTile(request.layer, request.z, request.x, request.y)
    }
    return null
  }

  // Отметить обращение для LRU; если файл пережил базу (сброс схемы) — добавить строку.
  if (getTileRow(request.layer, request.z, request.x, request.y) !== undefined) {
    touchTile(request.layer, request.z, request.x, request.y)
  } else {
    putTile(request.layer, request.z, request.x, request.y, ext, data.length)
  }
  return { data, ext }
}

/** Запись загруженного тайла: файл на диск, метаданные — в базу. */
async function storeTile(request: TileRequest, payload: TilePayload): Promise<void> {
  const path = tilePath(request.layer, request.z, request.x, request.y, payload.ext)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, payload.data)
  putTile(request.layer, request.z, request.x, request.y, payload.ext, payload.data.length)
}

/**
 * Держит суммарный объём кэша в пределах tile_cache_limit_mb: удаляет самые
 * давно использованные тайлы (файл и строку). protect — только что записанный
 * тайл, его не трогаем, даже если он сам больше лимита. Лимит 0 и меньше —
 * кэш не ограничен (настройка ещё без интерфейса, см. ФТ-12).
 */
async function enforceLimit(protect: TileRequest): Promise<void> {
  const limitBytes = getSettings().tileCacheLimitMb * 1024 * 1024
  if (limitBytes <= 0) return

  let total = totalTileBytes()
  while (total > limitBytes) {
    const victims = listTilesForEviction(EVICT_BATCH)
    if (victims.length === 0) break

    let freed = 0
    for (const victim of victims) {
      if (isSameTile(victim, protect)) continue
      await rm(tilePath(victim.layer, victim.z, victim.x, victim.y, victim.ext), { force: true })
      deleteTile(victim.layer, victim.z, victim.x, victim.y)
      freed += victim.sizeBytes
    }
    // Ничего не освободили — в партии оказался только защищённый тайл.
    if (freed === 0) break
    total -= freed
  }
}

/** Часть кэша, видимая TileService как обычный провайдер (только чтение). */
export const diskTileCache: TileProvider = {
  id: 'disk-cache',
  layers: TILE_LAYERS,
  getTile: readTile
}

export const diskCacheStore = {
  store: storeTile,
  enforceLimit
}
