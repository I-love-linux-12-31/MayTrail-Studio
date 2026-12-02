import assert from 'node:assert/strict'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { app, net } from 'electron'
import { closeDatabase, openDatabase } from '../src/main/database'
import { SCHEMA_VERSION, runMigrations } from '../src/main/schema'
import { createEmptyRoute, drawRouteLine } from '../src/main/routeDrawing'
import { OverpassUnavailable, AreaTooLarge } from '../src/main/osm/download'
import { searchSegmentRoads } from '../src/main/osm/segmentRoads'
import { clearTrailCache, trailCacheStats } from '../src/main/osm/trailCache'
import { cachedCellsArea, trailCellsInArea } from '../src/main/osm/trailCells'
import {
  areaPrefetchStatus,
  estimateAreaPrefetch,
  isAreaPrefetchRunning,
  startAreaPrefetch,
  stopAreaPrefetch
} from '../src/main/offline/areaPrefetch'
import { getTile } from '../src/main/tiles/tileService'
import { remoteTileProvider } from '../src/main/tiles/remoteProvider'
import { diskCacheStore } from '../src/main/tiles/diskCache'
import { listOsmWaysInBounds, replaceOsmWays, saveEditorCells, updateSettings, type OsmWayInput } from '../src/main/repository'
import { latToTileY, lngToTileX, rangeSize, tileRange } from '../src/shared/tileGrid'
import type { AreaPrefetchRequest } from '../src/shared/offline'
import type { Position } from '../src/shared/model'

function way(id: string, ...points: Position[]): OsmWayInput {
  return { osmId: id, tags: { highway: 'path' }, surface: 'trail', geometry: { type: 'LineString', coordinates: points } }
}

async function finished(): Promise<void> {
  const deadline = Date.now() + 5000
  while (isAreaPrefetchRunning() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(isAreaPrefetchRunning(), false, 'загрузка области не завершилась')
}

const district = { minLat: 56, minLng: 60, maxLat: 56.2, maxLng: 60.2 }

export function testTileGrid(): void {
  // Сверено с L.CRS.EPSG3857 и L.CRS.EPSG3395 (Leaflet 1.9.4).
  assert.equal(lngToTileX(60.6, 10), 684)
  assert.equal(latToTileY(56.84, 10, 'EPSG:3857'), 314)
  assert.equal(latToTileY(56.84, 10, 'EPSG:3395'), 315)
  assert.equal(latToTileY(56.37, 16, 'EPSG:3395'), 20344)
  assert.equal(latToTileY(57.06, 18, 'EPSG:3857'), 80230)
  assert.equal(latToTileY(57.06, 18, 'EPSG:3395'), 80464)
  assert.equal(lngToTileX(61.12, 18), 175578)
  assert.equal(lngToTileX(180, 3), 7)
  assert.equal(latToTileY(-89, 3, 'EPSG:3857'), 7)
  const range = tileRange({ minLat: 56.8, minLng: 60.5, maxLat: 56.9, maxLng: 60.7 }, 14, 'EPSG:3857')
  assert.ok(range.minY < range.maxY && range.minX < range.maxX)
  assert.equal(rangeSize(range), (range.maxX - range.minX + 1) * (range.maxY - range.minY + 1))
  // Граница по линии сетки не захватывает соседнюю ячейку троп.
  assert.deepEqual(trailCellsInArea({ minLat: 59, minLng: 30, maxLat: 59.04, maxLng: 30.06 }).map(cell => cell.key),
    ['1500,2950', '1501,2950', '1502,2950', '1500,2951', '1501,2951', '1502,2951'])
  const area = cachedCellsArea(['1500,2950', 'fine:12000,23600', 'fine:12100,23600', 'unknown'])
  assert.equal(area.cells, 2)
  // 2,22 × 2,22 км × cos 59° у крупной ячейки и 0,28 × 0,28 км × cos 59° у мелкой.
  assert.ok(Math.abs(area.areaKm2 - 2.586) < 0.01, String(area.areaKm2))
}

export function testTrailCache(): void {
  const inside = way('1', [60.05, 56.05], [60.06, 56.05])
  const border = way('2', [60.19, 56.1], [60.21, 56.1])
  const outside = way('3', [60.3, 56.1], [60.31, 56.1])
  openDatabase().prepare('UPDATE osm_meta SET district = ? WHERE id = 1').run(JSON.stringify(district))
  replaceOsmWays([inside, border])
  // Привязка у границы района подгружает ту же дорогу и ещё одну за границей.
  saveEditorCells(['fine:24120,22440', '1506,2805'], [border, outside])
  let stats = trailCacheStats()
  assert.deepEqual(stats.district, { ways: 2, bounds: district, updatedAt: stats.district.updatedAt })
  assert.ok(stats.district.updatedAt)
  assert.equal(stats.outside.ways, 1)
  assert.equal(stats.outside.cells, 2)
  assert.equal(stats.totalWays, 3)
  assert.equal(stats.busy, false)
  assert.ok(stats.bytes > 0)
  assert.throws(() => clearTrailCache('district'), /Неизвестный/)

  stats = clearTrailCache('outside')
  assert.equal(stats.district.ways, 2)
  assert.deepEqual(stats.outside, { ways: 0, cells: 0, areaKm2: 0 })
  assert.deepEqual(listOsmWaysInBounds({ minLng: 60, maxLng: 61, minLat: 56, maxLat: 57 }).map(w => w.osmId).sort(), ['1', '2'])
  // Дорога на границе осталась только в снимке района и уходит при его обновлении.
  replaceOsmWays([inside])
  assert.deepEqual(listOsmWaysInBounds({ minLng: 60, maxLng: 61, minLat: 56, maxLat: 57 }).map(w => w.osmId), ['1'])

  // Обновление района не трогает подгруженное вне района.
  saveEditorCells(['1506,2805'], [outside])
  replaceOsmWays([inside, border])
  assert.equal(trailCacheStats().outside.ways, 1)
  openDatabase().prepare('INSERT INTO osm_download_part (district, part, ways) VALUES (?, 1, ?)').run('{}', '[]')
  closeDatabase()

  stats = clearTrailCache('all')
  assert.equal(stats.totalWays, 0)
  assert.equal(stats.pendingParts, 0)
  assert.equal(stats.district.bounds, null)
  assert.equal(stats.district.updatedAt, null)
  assert.equal(openDatabase().prepare('SELECT COUNT(*) FROM osm_way_rtree').pluck().get(), 0)
  assert.equal(openDatabase().prepare('SELECT COUNT(*) FROM osm_editor_cell').pluck().get(), 0)
}

function request(patch: Partial<AreaPrefetchRequest> = {}): AreaPrefetchRequest {
  return { area: { minLat: 59, minLng: 30, maxLat: 59.04, maxLng: 30.06 }, trails: true, layers: [], minZoom: 12, maxZoom: 14, ...patch }
}

export async function testAreaPrefetchTrails(): Promise<void> {
  assert.throws(() => estimateAreaPrefetch(request({ area: { minLat: 59, minLng: 30, maxLat: 61.5, maxLng: 30.1 } })), /до 2°/)
  assert.throws(() => estimateAreaPrefetch(request({ trails: false })), /хотя бы одну/)
  assert.throws(() => estimateAreaPrefetch(request({ minZoom: 15, maxZoom: 14 })), /Масштаб/)
  assert.throws(() => estimateAreaPrefetch({ ...request(), layers: ['yandex_map'] }), /Неизвестный слой/)
  assert.deepEqual(estimateAreaPrefetch(request()).trails, { cells: 6, pending: 6 })

  // Одна ячейка уже проверена при привязке, ячейки внутри района пропускаются.
  saveEditorCells(['1500,2950'], [])
  openDatabase().prepare('UPDATE osm_meta SET loaded = 1, district = ? WHERE id = 1')
    .run(JSON.stringify({ minLat: 59.02, minLng: 30.04, maxLat: 59.1, maxLng: 30.1 }))
  assert.deepEqual(estimateAreaPrefetch(request()).trails, { cells: 6, pending: 4 })

  const road = way('900', [30.005, 59.005], [30.035, 59.005])
  const calls: string[] = []
  const pauses: number[] = []
  startAreaPrefetch(request(), {
    async fetchWays(bounds) {
      calls.push(bounds)
      // Сначала шлюз перегружен, затем ответ целиком слишком велик — грузим по частям.
      if (calls.length === 1) throw new OverpassUnavailable('HTTP 504', true)
      if (calls.length === 2) throw new AreaTooLarge('HTTP 413')
      return calls.length === 3 ? [road] : []
    },
    async pause(_signal, delayMs) { pauses.push(delayMs) }
  })
  assert.throws(() => startAreaPrefetch(request()), /уже идёт/)
  assert.throws(() => clearTrailCache('outside'), /Остановите/)
  await finished()
  const status = areaPrefetchStatus()
  assert.equal(status.phase, 'done')
  assert.equal(status.error, null)
  assert.equal(status.trails.error, null)
  assert.deepEqual([status.trails.completed, status.trails.total, status.trails.ways], [4, 4, 1])
  assert.deepEqual(pauses, [30_000])
  assert.deepEqual(calls, ['59,30,59.04,30.06', '59,30.02,59.02,30.06', '59,30.02,59.02,30.04', '59,30.04,59.02,30.06',
    '59.02,30,59.04,30.04'])
  assert.deepEqual(estimateAreaPrefetch(request()).trails, { cells: 6, pending: 0 })

  // Привязка в подготовленной области обходится без сети.
  const routeId = createEmptyRoute({ name: 'Подготовленная область', year: 2027, doNotSnap: false })
  const { segments: [segment] } = drawRouteLine({ routeId, existingVariantCount: 0, points: [[30.005, 59.0051], [30.035, 59.0051]] })
  const offline = async () => { throw new Error('Лишний сетевой запрос') }
  const choices = await searchSegmentRoads(segment.id, new AbortController().signal, () => {}, offline, offline)
  assert.equal(choices[0].osmId, '900')

  // Сбой Overpass по тропам не мешает подложкам и показывается отдельно.
  openDatabase().prepare('DELETE FROM osm_editor_cell').run()
  const failing = startAreaPrefetch(request({ area: { minLat: 59, minLng: 30, maxLat: 59.02, maxLng: 30.02 }, layers: ['osm'], minZoom: 12, maxZoom: 12 }), {
    async fetchWays() { throw new Error('HTTP 400') },
    async loadTile() { return { kind: 'downloaded', bytes: 100 } }
  })
  assert.equal(failing.phase, 'trails')
  await finished()
  const after = areaPrefetchStatus()
  assert.equal(after.trails.error, 'HTTP 400')
  assert.equal(after.tiles.downloaded, after.tiles.total)
  assert.ok(after.tiles.total > 0)
}

export async function testAreaPrefetchTiles(): Promise<void> {
  const tilesOnly = request({ trails: false, layers: ['osm', 'yandex_sat'], minZoom: 12, maxZoom: 17 })
  const estimate = estimateAreaPrefetch(tilesOnly)
  const [osm, yandex] = estimate.layers
  assert.deepEqual([osm.minZoom, osm.maxZoom, yandex.maxZoom], [12, 16, 17])
  assert.ok(estimate.warnings.some(text => text.includes('до масштаба 16')))
  assert.equal(estimate.blocker, null)
  assert.equal(estimate.totalTiles, osm.tiles + yandex.tiles)

  // Сохранённый тайл учитывается в оценке и не скачивается повторно.
  const x = lngToTileX(30.03, 12), y = latToTileY(59.02, 12, 'EPSG:3857')
  await diskCacheStore.store({ layer: 'osm', z: 12, x, y }, { data: Buffer.from([0x89, 0x50, 0x4e, 0x47]), ext: 'png' })
  assert.equal(estimateAreaPrefetch(tilesOnly).layers[0].cached, 1)
  assert.equal(await diskCacheStore.has({ layer: 'osm', z: 12, x, y }), true)
  assert.equal(await diskCacheStore.has({ layer: 'osm', z: 12, x: x + 1, y }), false)

  const seen = new Set<string>()
  let active = 0
  let peak = 0
  startAreaPrefetch(tilesOnly, {
    async loadTile(tile) {
      const key = `${tile.layer}/${tile.z}/${tile.x}/${tile.y}`
      assert.ok(!seen.has(key), key)
      seen.add(key)
      active++
      peak = Math.max(peak, active)
      await new Promise(resolve => setImmediate(resolve))
      active--
      if (tile.layer === 'yandex_sat') return { kind: 'failed', message: 'HTTP 429' }
      return tile.x === x && tile.y === y && tile.z === 12 ? { kind: 'cached' } : tile.z === 16 ? { kind: 'missing' } : { kind: 'downloaded', bytes: 10 }
    }
  })
  await finished()
  const status = areaPrefetchStatus()
  assert.equal(peak, 2)
  assert.equal(status.tiles.cached, 1)
  assert.ok(status.tiles.missing > 0)
  assert.equal(status.tiles.bytes, status.tiles.downloaded * 10)
  // Яндекс отвечает ошибкой — после восьми сбоев подряд слой прекращается.
  assert.deepEqual(status.layerErrors, [{ layer: 'yandex_sat', message: 'HTTP 429' }])
  // Второй поток мог успеть отправить ещё один запрос до остановки слоя.
  assert.ok(status.tiles.failed >= 8 && status.tiles.failed <= 9, String(status.tiles.failed))
  assert.equal(status.tiles.total, osm.tiles + status.tiles.failed)
  assert.equal(status.tiles.completed, status.tiles.total)

  // Остановка прерывает загрузку, лимиты проверяются до начала.
  startAreaPrefetch(tilesOnly, { async loadTile() { stopAreaPrefetch(); return { kind: 'downloaded', bytes: 1 } } })
  await finished()
  assert.equal(areaPrefetchStatus().phase, 'stopped')
  assert.ok(areaPrefetchStatus().tiles.completed < osm.tiles)
  assert.match(estimateAreaPrefetch(request({ area: { minLat: 56, minLng: 60, maxLat: 57.5, maxLng: 61.5 }, trails: false, layers: ['google_sat'], maxZoom: 16 })).blocker ?? '',
    /Слишком много/)
  updateSettings({ tileCacheLimitMb: 1 })
  assert.match(estimateAreaPrefetch(tilesOnly).blocker ?? '', /не поместится/)
  assert.throws(() => startAreaPrefetch(tilesOnly), /не поместится/)
  updateSettings({ tileCacheLimitMb: 0 })
  assert.equal(estimateAreaPrefetch(tilesOnly).blocker, null)
}

/** Миграция признака района: база до неё уже содержит дороги района и подгруженные вне его. */
export function testInDistrictMigration(): void {
  // База версии 8 — последней до миграции признака района. Номера применённых
  // миграций не меняются, поэтому тест не зависит от более поздних миграций.
  closeDatabase()
  const db = new Database(join(app.getPath('userData'), 'maytrail.sqlite'))
  runMigrations(db, 8)
  db.prepare('UPDATE osm_meta SET loaded = 1, district = ? WHERE id = 1').run(JSON.stringify(district))
  const insert = db.prepare("INSERT INTO osm_way (id, osm_id, geometry, for_editor) VALUES (?, ?, '{}', ?)")
  const index = db.prepare('INSERT INTO osm_way_rtree (id, min_lng, max_lng, min_lat, max_lat) VALUES (?, ?, ?, ?, ?)')
  for (const [id, forEditor, lng] of [[1, 0, 60.1], [2, 1, 60.19], [3, 1, 60.5]]) {
    insert.run(id, String(id), forEditor)
    index.run(id, lng, lng + 0.02, 56.1, 56.1)
  }
  db.close()
  assert.deepEqual(openDatabase().prepare('SELECT in_district FROM osm_way ORDER BY id').pluck().all(), [1, 1, 0])
  assert.equal(openDatabase().pragma('user_version', { simple: true }), SCHEMA_VERSION)
}

export async function testDisconnectedMap() {
  const cached = { layer: 'google_sat', z: 2, x: 1, y: 1 } as const
  const image = { data: Buffer.from([255, 216, 255, 217]), ext: 'jpg' } as const
  await diskCacheStore.store(cached, image)
  const points: Position[] = [[60.5, 56.8], [60.51, 56.8]]
  saveEditorCells(['another-cell'], [way('801', ...points)])
  const id = createEmptyRoute({ name: 'Частичный кэш', year: 2027, doNotSnap: false })
  const { segments: [segment] } = drawRouteLine({ routeId: id, existingVariantCount: 0, points })

  const wasOnline = net.isOnline, remote = remoteTileProvider.getTile
  let tileRequests = 0, roadRequests = 0
  try {
    net.isOnline = () => false
    remoteTileProvider.getTile = async () => { tileRequests++; return image }
    assert.deepEqual(await getTile(cached), { ok: true, ...image, fromCache: true })
    const missing = { ...cached, x: 2 }
    assert.deepEqual(await getTile(missing), { ok: false, reason: 'offline' })
    assert.equal(tileRequests, 0)
    const candidates = await searchSegmentRoads(segment.id, new AbortController().signal, () => {},
      async () => { roadRequests++; return [] })
    assert.equal(candidates[0]?.osmId, '801')
    assert.equal(roadRequests, 0)

    net.isOnline = () => true
    assert.deepEqual(await getTile(missing), { ok: true, ...image, fromCache: false })
    assert.deepEqual(await getTile(missing), { ok: true, ...image, fromCache: true })
    assert.equal(tileRequests, 1)
  } finally {
    net.isOnline = wasOnline
    remoteTileProvider.getTile = remote
  }
}

export async function testAreaDisconnectAndResume() {
  const plan = request({ trails: false, layers: ['osm'], minZoom: 14, maxZoom: 14 })
  const total = estimateAreaPrefetch(plan).totalTiles
  assert.ok(total > 2)
  const wasOnline = net.isOnline, remote = remoteTileProvider.getTile
  let online = true, attempts = 0
  try {
    net.isOnline = () => online
    const image = { data: Buffer.from([137, 80, 78, 71]), ext: 'png' }
    remoteTileProvider.getTile = async () => {
      if (++attempts === 1) return image
      online = false
      throw new Error('Соединение прервано')
    }
    startAreaPrefetch(plan)
    await finished()
    const interrupted = areaPrefetchStatus()
    assert.equal(interrupted.phase, 'stopped')
    assert.match(interrupted.error ?? '', /интернет/i)
    assert.equal(interrupted.tiles.downloaded, 1)
    assert.equal(interrupted.tiles.missing, 0)
    assert.deepEqual(interrupted.layerErrors, [])
    assert.equal(estimateAreaPrefetch(plan).downloadTiles, total - 1)

    attempts = 0
    online = true
    remoteTileProvider.getTile = async () => { attempts++; return image }
    startAreaPrefetch(plan)
    await finished()
    const resumed = areaPrefetchStatus()
    assert.equal(resumed.phase, 'done')
    assert.equal(resumed.error, null)
    assert.equal(resumed.tiles.cached, 1)
    assert.equal(resumed.tiles.downloaded, total - 1)
    assert.equal(attempts, total - 1)
  } finally {
    net.isOnline = wasOnline
    remoteTileProvider.getTile = remote
  }
}
