import type { LineString, OsmWay, Surface } from '@shared/model'
import { openDatabase } from '../database'
import { bboxOf, parseLineString, parseTags, stringifyLineString, type Bbox } from './helpers'

// Доступ к локальному кэшу данных OpenStreetMap (ФТ-06, ФТ-08, ФТ-13).
// osm_way — дороги/тропы, osm_way_rtree — их пространственный индекс,
// osm_meta — статус выгрузки по району (одна строка с id = 1).

export const osmWayChanges = new EventTarget()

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

export function getLoadedDistrict(): Bbox | null {
  const value = openDatabase().prepare('SELECT district FROM osm_meta WHERE loaded=1 AND id=1').pluck().get()
  return typeof value === 'string' ? JSON.parse(value) : null
}

function storeWays(ways: OsmWayInput[], forEditor: boolean): void {
  const db = openDatabase()
  const lookup = db.prepare('SELECT id FROM osm_way WHERE osm_id=?')
  const insert = db.prepare('INSERT INTO osm_way (geometry,tags,surface,for_editor,osm_id) VALUES (?,?,?,?,?)')
  const update = db.prepare('UPDATE osm_way SET geometry=?, tags=?, surface=?, for_editor=max(for_editor,?) WHERE id=?')
  const index = db.prepare('INSERT OR REPLACE INTO osm_way_rtree (id,min_lng,max_lng,min_lat,max_lat) VALUES (?,?,?,?,?)')
  for (const way of ways) {
    const data = [stringifyLineString(way.geometry), JSON.stringify(way.tags), way.surface, Number(forEditor)]
    const stored = lookup.get(way.osmId) as { id: number } | undefined
    const id = stored ? stored.id : insert.run(...data, way.osmId).lastInsertRowid
    if (stored) update.run(...data, id)
    const b = bboxOf(way.geometry)
    index.run(id, b.minLng, b.maxLng, b.minLat, b.maxLat)
  }
}

export function replaceOsmWays(ways: OsmWayInput[]): void {
  const db = openDatabase()
  db.transaction(() => {
    db.prepare('DELETE FROM osm_way_rtree WHERE id IN (SELECT id FROM osm_way WHERE for_editor=0)').run()
    db.prepare('DELETE FROM osm_way WHERE for_editor=0').run()
    storeWays(ways, false)
    db.prepare(`UPDATE osm_meta SET loaded = 1, updated_at = datetime('now') WHERE id = 1`).run()
  })()
  osmWayChanges.dispatchEvent(new Event('change'))
}

export function hasEditorCell(key: string): boolean {
  return !!openDatabase().prepare('SELECT 1 FROM osm_editor_cell WHERE cell=?').get(key)
}

export function saveEditorCells(keys: string[], ways: OsmWayInput[]): void {
  const db = openDatabase()
  db.transaction(() => {
    storeWays(ways, true)
    const mark = db.prepare('INSERT OR IGNORE INTO osm_editor_cell(cell) VALUES (?)')
    for (const key of keys) mark.run(key)
  })()
  if (ways.length) osmWayChanges.dispatchEvent(new Event('change'))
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

export function getOsmWay(osmId: string): OsmWay | undefined {
  const row = openDatabase().prepare('SELECT * FROM osm_way WHERE osm_id = ?').get(osmId) as OsmWayRow | undefined
  return row && mapOsmWay(row)
}

export function getOsmSurface(osmId: string): Surface | undefined {
  return openDatabase().prepare('SELECT surface FROM osm_way WHERE osm_id = ?').pluck().get(osmId) as Surface | undefined
}
