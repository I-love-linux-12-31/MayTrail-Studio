import type { LineString, OsmWay, Surface } from '@shared/model'
import { openDatabase } from '../database'
import { bboxOf, parseLineString, parseTags, stringifyLineString, type Bbox } from './helpers'

// Доступ к локальному кэшу данных OpenStreetMap (ФТ-06, ФТ-08, ФТ-13).
// osm_way — дороги/тропы, osm_way_rtree — их пространственный индекс,
// osm_meta — статус выгрузки по району (одна строка с id = 1).

interface OsmWayRow {
  id: number
  osm_id: string
  geometry: string
  tags: string
  surface: string
}

function mapOsmWay(row: OsmWayRow): OsmWay {
  return {
    id: row.id,
    osmId: row.osm_id,
    geometry: parseLineString(row.geometry),
    tags: parseTags(row.tags),
    surface: row.surface as Surface
  }
}

export interface OsmWayInput {
  osmId: string
  geometry: LineString
  tags: Record<string, string>
  surface: Surface
}

export interface OsmMeta {
  loaded: boolean
  updatedAt: string | null
}

interface OsmMetaRow {
  loaded: number
  updated_at: string | null
}

export function getOsmMeta(): OsmMeta {
  const row = openDatabase().prepare('SELECT loaded, updated_at FROM osm_meta WHERE id = 1').get() as OsmMetaRow
  return { loaded: row.loaded !== 0, updatedAt: row.updated_at }
}

/** Полная замена данных OSM по району (ФТ-13): очищает таблицу и вставляет заново. */
export function replaceOsmWays(ways: OsmWayInput[]): void {
  const db = openDatabase()
  const insertWay = db.prepare('INSERT INTO osm_way (osm_id, geometry, tags, surface) VALUES (?, ?, ?, ?)')
  const insertRtree = db.prepare(
    'INSERT INTO osm_way_rtree (id, min_lng, max_lng, min_lat, max_lat) VALUES (?, ?, ?, ?, ?)'
  )
  db.transaction(() => {
    db.prepare('DELETE FROM osm_way').run()
    db.prepare('DELETE FROM osm_way_rtree').run()
    for (const way of ways) {
      const result = insertWay.run(way.osmId, stringifyLineString(way.geometry), JSON.stringify(way.tags), way.surface)
      const id = Number(result.lastInsertRowid)
      const bbox = bboxOf(way.geometry)
      insertRtree.run(id, bbox.minLng, bbox.maxLng, bbox.minLat, bbox.maxLat)
    }
    db.prepare(`UPDATE osm_meta SET loaded = 1, updated_at = datetime('now') WHERE id = 1`).run()
  })()
}

/** Дороги/тропы OSM, чей bbox пересекается с заданным прямоугольником (ФТ-06). */
export function listOsmWaysInBounds(bounds: Bbox): OsmWay[] {
  const rows = openDatabase()
    .prepare(
      `SELECT osm_way.*
       FROM osm_way
       JOIN osm_way_rtree ON osm_way_rtree.id = osm_way.id
       WHERE osm_way_rtree.min_lng <= ? AND osm_way_rtree.max_lng >= ?
         AND osm_way_rtree.min_lat <= ? AND osm_way_rtree.max_lat >= ?`
    )
    .all(bounds.maxLng, bounds.minLng, bounds.maxLat, bounds.minLat) as OsmWayRow[]
  return rows.map(mapOsmWay)
}

export function getOsmSurface(osmId: string): Surface | undefined {
  return openDatabase().prepare('SELECT surface FROM osm_way WHERE osm_id = ?').pluck().get(osmId) as Surface | undefined
}
