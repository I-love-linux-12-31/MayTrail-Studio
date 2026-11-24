import type { Tile, TileLayer } from '@shared/model'
import { openDatabase } from '../database'

// Доступ к метаданным кэша тайлов (ФТ-15). Сами файлы PNG/JPG лежат на диске,
// в БД хранятся только сведения для LRU-вытеснения и ограничения объёма.

interface TileRow {
  layer: string
  z: number
  x: number
  y: number
  ext: string
  size_bytes: number
  accessed_at: string
}

function mapTile(row: TileRow): Tile {
  return {
    layer: row.layer as TileLayer,
    z: row.z,
    x: row.x,
    y: row.y,
    ext: row.ext,
    sizeBytes: row.size_bytes,
    accessedAt: row.accessed_at
  }
}

export function getTile(layer: TileLayer, z: number, x: number, y: number): Tile | undefined {
  const row = openDatabase()
    .prepare('SELECT * FROM tile WHERE layer = ? AND z = ? AND x = ? AND y = ?')
    .get(layer, z, x, y) as TileRow | undefined
  return row ? mapTile(row) : undefined
}

export function putTile(layer: TileLayer, z: number, x: number, y: number, ext: string, sizeBytes: number): Tile {
  const db = openDatabase()
  db.prepare(
    `INSERT INTO tile (layer, z, x, y, ext, size_bytes, accessed_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT (layer, z, x, y) DO UPDATE SET
       ext = excluded.ext,
       size_bytes = excluded.size_bytes,
       accessed_at = excluded.accessed_at`
  ).run(layer, z, x, y, ext, sizeBytes)
  return getTile(layer, z, x, y)!
}

export function touchTile(layer: TileLayer, z: number, x: number, y: number): void {
  openDatabase()
    .prepare(`UPDATE tile SET accessed_at = datetime('now') WHERE layer = ? AND z = ? AND x = ? AND y = ?`)
    .run(layer, z, x, y)
}

export function deleteTile(layer: TileLayer, z: number, x: number, y: number): void {
  openDatabase().prepare('DELETE FROM tile WHERE layer = ? AND z = ? AND x = ? AND y = ?').run(layer, z, x, y)
}

/** Самые давно использованные тайлы — кандидаты на вытеснение (LRU). */
export function listTilesForEviction(limit: number): Tile[] {
  const rows = openDatabase()
    .prepare('SELECT * FROM tile ORDER BY accessed_at ASC, size_bytes DESC LIMIT ?')
    .all(limit) as TileRow[]
  return rows.map(mapTile)
}

/** Суммарный объём кэша в байтах — для проверки лимита из настроек. */
export function totalTileBytes(): number {
  const row = openDatabase().prepare('SELECT COALESCE(SUM(size_bytes), 0) AS total FROM tile').get() as {
    total: number
  }
  return row.total
}

/** Статистика одного слоя кэша: число тайлов и суммарный объём (ФТ-15). */
export interface TileStatsRow {
  layer: TileLayer
  tiles: number
  bytes: number
}

/** Статистика кэша по слоям — для показа в настройках (ФТ-15). */
export function tileStatsByLayer(): TileStatsRow[] {
  const rows = openDatabase()
    .prepare(
      'SELECT layer, COUNT(*) AS tiles, COALESCE(SUM(size_bytes), 0) AS bytes FROM tile GROUP BY layer'
    )
    .all() as { layer: string; tiles: number; bytes: number }[]
  return rows.map((row) => ({ layer: row.layer as TileLayer, tiles: row.tiles, bytes: row.bytes }))
}

/** Полная очистка метаданных кэша; файлы удаляет diskCache (ФТ-15). */
export function clearTiles(layer?: TileLayer): void {
  const db = openDatabase()
  if (layer === undefined) db.prepare('DELETE FROM tile').run()
  else db.prepare('DELETE FROM tile WHERE layer = ?').run(layer)
}

/** Сколько тайлов прямоугольника номеров x/y одного масштаба уже в кэше. */
export function countTilesInRange(layer: TileLayer, z: number, minX: number, maxX: number, minY: number, maxY: number): number {
  return openDatabase()
    .prepare('SELECT COUNT(*) FROM tile WHERE layer = ? AND z = ? AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?')
    .pluck()
    .get(layer, z, minX, maxX, minY, maxY) as number
}

/** Средний размер тайла слоя в кэше — для оценки объёма заблаговременной загрузки. */
export function tileSizeSample(layer: TileLayer): { tiles: number; averageBytes: number } {
  const row = openDatabase()
    .prepare('SELECT COUNT(*) AS tiles, COALESCE(AVG(size_bytes), 0) AS average FROM tile WHERE layer = ?')
    .get(layer) as { tiles: number; average: number }
  return { tiles: row.tiles, averageBytes: row.average }
}
