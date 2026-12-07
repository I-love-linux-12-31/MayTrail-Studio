import { hadSnap } from '@shared/model'
import type {
  LineString,
  Node,
  OsmWayPart,
  Route,
  Segment,
  SegmentState,
  SegmentSurface,
  Surface,
  SurfaceSource
} from '@shared/model'
import { openDatabase } from '../database'
import { bboxOf, parseLineString, polylineLengthM, stringifyLineString, toBoolean, toInteger, type Bbox } from './helpers'

// Доступ к маршруту и его составным частям: узлы, участки, фрагменты покрытия.
// Схема: route 1—* node, route 1—* segment, segment 1—* segment_surface.
// RTree-таблицы segment_rtree ведутся здесь вручную: внешние ключи на виртуальные
// таблицы не действуют, поэтому bbox удаляется и вставляется вместе с участком.

// --- Route ------------------------------------------------------------------

interface RouteRow {
  id: number
  name: string
  year: number
  is_archive: number
  do_not_snap: number
  aligned_at: string | null
  created_at: string
  updated_at: string
}

function mapRoute(row: RouteRow): Route {
  return {
    id: row.id,
    name: row.name,
    year: row.year,
    isArchive: toBoolean(row.is_archive),
    doNotSnap: toBoolean(row.do_not_snap),
    alignedAt: row.aligned_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export interface RouteInput {
  name: string
  year: number
  isArchive?: boolean
  doNotSnap?: boolean
}

export type RoutePatch = Partial<RouteInput>

export function listRoutes(includeArchived: boolean): Route[] {
  const db = openDatabase()
  const rows = (
    includeArchived
      ? db.prepare('SELECT * FROM route ORDER BY year DESC, name ASC').all()
      : db.prepare('SELECT * FROM route WHERE is_archive = 0 ORDER BY year DESC, name ASC').all()
  ) as RouteRow[]
  return rows.map(mapRoute)
}

export function getRoute(id: number): Route | undefined {
  const row = openDatabase().prepare('SELECT * FROM route WHERE id = ?').get(id) as RouteRow | undefined
  return row ? mapRoute(row) : undefined
}

export function createRoute(input: RouteInput): Route {
  const db = openDatabase()
  const result = db
    .prepare('INSERT INTO route (name, year, is_archive, do_not_snap) VALUES (?, ?, ?, ?)')
    .run(input.name, input.year, toInteger(input.isArchive ?? false), toInteger(input.doNotSnap ?? false))
  return getRoute(Number(result.lastInsertRowid))!
}

export function updateRoute(id: number, patch: RoutePatch): Route | undefined {
  const fields: string[] = []
  const values: (string | number)[] = []
  if (patch.name !== undefined) {
    fields.push('name = ?')
    values.push(patch.name)
  }
  if (patch.year !== undefined) {
    fields.push('year = ?')
    values.push(patch.year)
  }
  if (patch.isArchive !== undefined) {
    fields.push('is_archive = ?')
    values.push(toInteger(patch.isArchive))
  }
  if (patch.doNotSnap !== undefined) {
    fields.push('do_not_snap = ?')
    values.push(toInteger(patch.doNotSnap))
  }
  if (fields.length === 0) return getRoute(id)
  fields.push("updated_at = datetime('now')")
  openDatabase().prepare(`UPDATE route SET ${fields.join(', ')} WHERE id = ?`).run(...values, id)
  return getRoute(id)
}

/** Отметка «выровнен» у архивного трека (ФТ-10): время отметки или её снятие. */
export function setRouteAligned(id: number, aligned: boolean): void {
  openDatabase()
    .prepare("UPDATE route SET aligned_at = CASE WHEN ? THEN datetime('now') ELSE NULL END WHERE id = ?")
    .run(toInteger(aligned), id)
}

/** Удаляет маршрут; каскадно узлы, участки, покрытия и варианты. */
export function deleteRoute(id: number): void {
  const db = openDatabase()
  db.transaction(() => {
    const segments = db.prepare('SELECT id FROM segment WHERE route_id = ?').all(id) as { id: number }[]
    const removeRtree = db.prepare('DELETE FROM segment_rtree WHERE id = ?')
    for (const { id: segmentId } of segments) removeRtree.run(segmentId)
    db.prepare('DELETE FROM route WHERE id = ?').run(id)
  })()
}

// --- Node -------------------------------------------------------------------

interface NodeRow {
  id: number
  route_id: number
  lat: number
  lng: number
}

function mapNode(row: NodeRow): Node {
  return { id: row.id, routeId: row.route_id, lat: row.lat, lng: row.lng }
}

export function listNodesByRoute(routeId: number): Node[] {
  const rows = openDatabase().prepare('SELECT * FROM node WHERE route_id = ? ORDER BY id').all(routeId) as NodeRow[]
  return rows.map(mapNode)
}

export function createNode(routeId: number, lat: number, lng: number): Node {
  const result = openDatabase().prepare('INSERT INTO node (route_id, lat, lng) VALUES (?, ?, ?)').run(routeId, lat, lng)
  const row = openDatabase()
    .prepare('SELECT * FROM node WHERE id = ?')
    .get(Number(result.lastInsertRowid)) as NodeRow
  return mapNode(row)
}

/** Перемещает узел и концы связанных участков в одной транзакции (ФТ-03). */
export function moveNode(id: number, lat: number, lng: number): Node | undefined {
  const db = openDatabase()
  return db.transaction(() => {
    const row = db
      .prepare('UPDATE node SET lat = ?, lng = ? WHERE id = ? RETURNING *')
      .get(lat, lng, id) as NodeRow | undefined
    if (!row) return undefined

    const segments = db
      .prepare('SELECT * FROM segment WHERE start_node_id = ? OR end_node_id = ?')
      .all(id, id) as SegmentRow[]
    for (const segmentRow of segments) {
      const segment = mapSegment(segmentRow)
      const { coordinates } = segment.geometry
      const same = ([x, y]: number[]) => x === lng && y === lat
      if ((segment.startNodeId !== id || same(coordinates[0])) &&
          (segment.endNodeId !== id || same(coordinates[coordinates.length - 1]))) continue
      if (segment.startNodeId === id) coordinates[0] = [lng, lat]
      if (segment.endNodeId === id) coordinates[coordinates.length - 1] = [lng, lat]

      updateSegment(segment.id, {
        geometry: segment.geometry, state: hadSnap(segment) ? 'snap_outdated' : segment.state,
        lengthM: segment.lengthM === null ? null : polylineLengthM(coordinates)
      })
    }
    return mapNode(row)
  })()
}

/** Удаляет узел; каскадно удаляются участки, ссылающиеся на него. */
export function deleteNode(id: number): void {
  const db = openDatabase()
  db.transaction(() => {
    const segments = db
      .prepare('SELECT id FROM segment WHERE start_node_id = ? OR end_node_id = ?')
      .all(id, id) as { id: number }[]
    const removeRtree = db.prepare('DELETE FROM segment_rtree WHERE id = ?')
    for (const { id: segmentId } of segments) removeRtree.run(segmentId)
    db.prepare('DELETE FROM node WHERE id = ?').run(id)
  })()
}

// --- Segment ----------------------------------------------------------------

interface SegmentRow {
  id: number
  route_id: number
  start_node_id: number
  end_node_id: number
  geometry: string
  length_m: number | null
  do_not_snap: number
  state: string
  osm_way_id: string | null
  osm_way_parts: string | null
  created_at: string
  updated_at: string
}

function mapSegment(row: SegmentRow): Segment {
  return {
    id: row.id,
    routeId: row.route_id,
    startNodeId: row.start_node_id,
    endNodeId: row.end_node_id,
    geometry: parseLineString(row.geometry),
    lengthM: row.length_m,
    doNotSnap: toBoolean(row.do_not_snap),
    state: row.state as SegmentState,
    osmWayId: row.osm_way_id,
    ...(row.osm_way_parts && { osmWayParts: JSON.parse(row.osm_way_parts) }),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export interface SegmentInput {
  routeId: number
  startNodeId: number
  endNodeId: number
  geometry: LineString
  lengthM?: number | null
  doNotSnap?: boolean
  state?: SegmentState
  osmWayId?: string | null
  osmWayParts?: OsmWayPart[]
}

export interface SegmentPatch {
  startNodeId?: number
  endNodeId?: number
  geometry?: LineString
  lengthM?: number | null
  doNotSnap?: boolean
  state?: SegmentState
  osmWayId?: string | null
  osmWayParts?: OsmWayPart[]
}

export function listSegmentsByRoute(routeId: number): Segment[] {
  const rows = openDatabase().prepare('SELECT * FROM segment WHERE route_id = ? ORDER BY id').all(routeId) as SegmentRow[]
  return rows.map(mapSegment)
}

export function getSegment(id: number): Segment | undefined {
  const row = openDatabase().prepare('SELECT * FROM segment WHERE id = ?').get(id) as SegmentRow | undefined
  return row ? mapSegment(row) : undefined
}

function discardOutdatedSnap<T extends SegmentPatch>(change: T, previous?: Pick<SegmentPatch, 'state' | 'doNotSnap'>): T {
  const excluded = change.doNotSnap ?? previous?.doNotSnap
  const state = change.state ?? previous?.state
  if (excluded && state === 'snap_outdated') {
    return { ...change, state: 'not_snapped', osmWayId: null, osmWayParts: [] }
  }
  return change
}

export function createSegment(input: SegmentInput): Segment {
  const db = openDatabase()
  input = discardOutdatedSnap(input)
  const insertSegment = db.prepare(
    `INSERT INTO segment (route_id, start_node_id, end_node_id, geometry, length_m, do_not_snap, state, osm_way_id, osm_way_parts)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const insertRtree = db.prepare(
    'INSERT INTO segment_rtree (id, min_lng, max_lng, min_lat, max_lat) VALUES (?, ?, ?, ?, ?)'
  )
  const id = db.transaction(() => {
    const result = insertSegment.run(
      input.routeId,
      input.startNodeId,
      input.endNodeId,
      stringifyLineString(input.geometry),
      input.lengthM ?? null,
      toInteger(input.doNotSnap ?? false),
      input.state ?? 'not_snapped',
      input.osmWayParts?.[0]?.osmId ?? input.osmWayId ?? null,
      input.osmWayParts?.length ? JSON.stringify(input.osmWayParts) : null
    )
    const segmentId = Number(result.lastInsertRowid)
    const bbox = bboxOf(input.geometry)
    insertRtree.run(segmentId, bbox.minLng, bbox.maxLng, bbox.minLat, bbox.maxLat)
    return segmentId
  })()
  return getSegment(id)!
}

export function updateSegment(id: number, patch: SegmentPatch): Segment | undefined {
  const db = openDatabase()
  if (patch.doNotSnap === true || patch.state === 'snap_outdated') {
    patch = discardOutdatedSnap(patch, getSegment(id))
  }
  const fields: string[] = []
  const values: (string | number | null)[] = []
  if (patch.startNodeId !== undefined) {
    fields.push('start_node_id = ?')
    values.push(patch.startNodeId)
  }
  if (patch.endNodeId !== undefined) {
    fields.push('end_node_id = ?')
    values.push(patch.endNodeId)
  }
  if (patch.lengthM !== undefined) {
    fields.push('length_m = ?')
    values.push(patch.lengthM)
  }
  if (patch.doNotSnap !== undefined) {
    fields.push('do_not_snap = ?')
    values.push(toInteger(patch.doNotSnap))
  }
  if (patch.osmWayId !== undefined || patch.osmWayParts !== undefined) {
    fields.push('osm_way_id = ?', 'osm_way_parts = ?')
    values.push(patch.osmWayParts?.[0]?.osmId ?? patch.osmWayId ?? null,
      patch.osmWayParts?.length ? JSON.stringify(patch.osmWayParts) : null)
  }
  if (patch.state !== undefined) {
    fields.push('state = ?')
    values.push(patch.state)
  }
  if (patch.geometry !== undefined) {
    fields.push('geometry = ?')
    values.push(stringifyLineString(patch.geometry))
  }
  if (fields.length === 0) return getSegment(id)
  fields.push("updated_at = datetime('now')")
  db.transaction(() => {
    db.prepare(`UPDATE segment SET ${fields.join(', ')} WHERE id = ?`).run(...values, id)
    if (patch.geometry !== undefined) {
      const bbox = bboxOf(patch.geometry)
      db.prepare('DELETE FROM segment_rtree WHERE id = ?').run(id)
      db.prepare(
        'INSERT INTO segment_rtree (id, min_lng, max_lng, min_lat, max_lat) VALUES (?, ?, ?, ?, ?)'
      ).run(id, bbox.minLng, bbox.maxLng, bbox.minLat, bbox.maxLat)
    }
  })()
  return getSegment(id)
}

export function deleteSegment(id: number): void {
  const db = openDatabase()
  db.transaction(() => {
    db.prepare('DELETE FROM segment_rtree WHERE id = ?').run(id)
    db.prepare('DELETE FROM segment WHERE id = ?').run(id)
  })()
}

/** Участки, чей bbox пересекается с заданным прямоугольником (ФТ-10). */
export function findSegmentsInBounds(bounds: Bbox, excludeRouteId?: number): Segment[] {
  const db = openDatabase()
  const params: number[] = [bounds.maxLng, bounds.minLng, bounds.maxLat, bounds.minLat]
  let sql = `
    SELECT segment.*
    FROM segment
    JOIN segment_rtree ON segment_rtree.id = segment.id
    WHERE segment_rtree.min_lng <= ? AND segment_rtree.max_lng >= ?
      AND segment_rtree.min_lat <= ? AND segment_rtree.max_lat >= ?`
  if (excludeRouteId !== undefined) {
    sql += ' AND segment.route_id != ?'
    params.push(excludeRouteId)
  }
  const rows = db.prepare(sql).all(...params) as SegmentRow[]
  return rows.map(mapSegment)
}

/** Маршруты, у которых есть участок в прямоугольнике, — без чтения геометрии. */
export function listRouteIdsInBounds(bounds: Bbox): number[] {
  const rows = openDatabase().prepare(`
    SELECT DISTINCT segment.route_id AS id
    FROM segment
    JOIN segment_rtree ON segment_rtree.id = segment.id
    WHERE segment_rtree.min_lng <= ? AND segment_rtree.max_lng >= ?
      AND segment_rtree.min_lat <= ? AND segment_rtree.max_lat >= ?`)
    .all(bounds.maxLng, bounds.minLng, bounds.maxLat, bounds.minLat) as { id: number }[]
  return rows.map(row => row.id)
}

// --- SegmentSurface ---------------------------------------------------------

interface SegmentSurfaceRow {
  id: number
  segment_id: number
  from_m: number
  to_m: number
  surface: string
  source: string
}

function mapSurface(row: SegmentSurfaceRow): SegmentSurface {
  return {
    id: row.id,
    segmentId: row.segment_id,
    fromM: row.from_m,
    toM: row.to_m,
    surface: row.surface as Surface,
    source: row.source as SurfaceSource
  }
}

export interface SegmentSurfaceInput {
  segmentId: number
  fromM: number
  toM: number
  surface: Surface
  source: SurfaceSource
}

export type SegmentSurfacePatch = Partial<Omit<SegmentSurfaceInput, 'segmentId'>>

export function listSurfacesBySegment(segmentId: number): SegmentSurface[] {
  const rows = openDatabase()
    .prepare('SELECT * FROM segment_surface WHERE segment_id = ? ORDER BY from_m')
    .all(segmentId) as SegmentSurfaceRow[]
  return rows.map(mapSurface)
}

/** Все фрагменты покрытия маршрута (ФТ-08), отсортированы по участку и от-метке. */
export function listSurfacesByRoute(routeId: number): SegmentSurface[] {
  const rows = openDatabase()
    .prepare(
      `SELECT ss.* FROM segment_surface ss
       JOIN segment s ON s.id = ss.segment_id
       WHERE s.route_id = ?
       ORDER BY s.id, ss.from_m`
    )
    .all(routeId) as SegmentSurfaceRow[]
  return rows.map(mapSurface)
}

export function createSurface(input: SegmentSurfaceInput): SegmentSurface {
  const result = openDatabase()
    .prepare('INSERT INTO segment_surface (segment_id, from_m, to_m, surface, source) VALUES (?, ?, ?, ?, ?)')
    .run(input.segmentId, input.fromM, input.toM, input.surface, input.source)
  const row = openDatabase()
    .prepare('SELECT * FROM segment_surface WHERE id = ?')
    .get(Number(result.lastInsertRowid)) as SegmentSurfaceRow
  return mapSurface(row)
}

export function updateSurface(id: number, patch: SegmentSurfacePatch): SegmentSurface | undefined {
  const fields: string[] = []
  const values: (string | number)[] = []
  if (patch.fromM !== undefined) {
    fields.push('from_m = ?')
    values.push(patch.fromM)
  }
  if (patch.toM !== undefined) {
    fields.push('to_m = ?')
    values.push(patch.toM)
  }
  if (patch.surface !== undefined) {
    fields.push('surface = ?')
    values.push(patch.surface)
  }
  if (patch.source !== undefined) {
    fields.push('source = ?')
    values.push(patch.source)
  }
  if (fields.length === 0) {
    const row = openDatabase()
      .prepare('SELECT * FROM segment_surface WHERE id = ?')
      .get(id) as SegmentSurfaceRow | undefined
    return row ? mapSurface(row) : undefined
  }
  openDatabase().prepare(`UPDATE segment_surface SET ${fields.join(', ')} WHERE id = ?`).run(...values, id)
  const row = openDatabase()
    .prepare('SELECT * FROM segment_surface WHERE id = ?')
    .get(id) as SegmentSurfaceRow | undefined
  return row ? mapSurface(row) : undefined
}

export function deleteSurface(id: number): void {
  openDatabase().prepare('DELETE FROM segment_surface WHERE id = ?').run(id)
}
