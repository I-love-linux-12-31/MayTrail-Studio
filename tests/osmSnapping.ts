import assert from 'node:assert/strict'
import { openDatabase } from '../src/main/database'
import { createEmptyRoute, drawRouteLine } from '../src/main/routeDrawing'
import { getRouteDetails } from '../src/main/routeOverview'
import { openRouteEditor, replayRouteEdit } from '../src/main/routeHistory'
import { createOverpassFetcher, OverpassUnavailable, osmStatus, parseWays, startOsmDownload, stopOsmDownload } from '../src/main/osm/download'
import { findSnap } from '../src/main/osm/snapping'
import { editRouteSegment } from '../src/main/segmentEditing'
import { createSurface, replaceOsmWays, type OsmWayInput } from '../src/main/repository'
import type { Position } from '../src/shared/model'

function way(id: string, ...points: Position[]): OsmWayInput {
  return { osmId: id, tags: { highway: 'path', name: 'Лесная тропа' }, surface: 'trail', geometry: { type: 'LineString', coordinates: points } }
}
async function idle() {
  for (let i = 0; i < 100 && osmStatus().running; i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(osmStatus().running, false)
}
export async function testOsm() {
  const road = way('1', [60,56.00008],[60.001,56.00012],[60.002,56.00008])
  const area = { minLat: 56, minLng: 60, maxLat: 56.30, maxLng: 60.01 }
  assert.throws(() => parseWays('{"remark":"timeout","elements":[]}'))
  const hosts: string[] = []
  const fetch = createOverpassFetcher(async url => {
    hosts.push(new URL(url).hostname)
    if (hosts.length === 1) throw new Error('HTTP 502')
    return '{"elements":[]}'
  })
  const signal = new AbortController().signal
  await fetch('56,60,56.1,60.1', signal)
  await fetch('56,60.1,56.1,60.2', signal)
  assert.equal(hosts.length, 3)
  assert.notEqual(hosts[0], hosts[1])
  assert.equal(hosts[1], hosts[2])
  const stop = new AbortController()
  let attempts = 0
  const cancelled = createOverpassFetcher(async () => {
    attempts++
    stop.abort()
    throw new Error('Загрузка остановлена')
  })
  await assert.rejects(cancelled('56,60,56.1,60.1', stop.signal), /остановлена/)
  assert.equal(attempts, 1)
  const unavailable = createOverpassFetcher(async () => { throw new Error('HTTP 504') })
  await assert.rejects(unavailable('56,60,56.1,60.1', signal), error =>
    error instanceof OverpassUnavailable && error.message.includes(hosts[0]) && error.message.includes(hosts[1]))
  let received = 0
  startOsmDownload(area, async () => {
    received++
    if (received === 1) throw new OverpassUnavailable('HTTP 504')
    if (received === 3) throw new Error('обрыв')
    return [road]
  })
  await idle()
  assert.equal(osmStatus().completed, 1)
  assert.equal(osmStatus().updatedAt, null)
  startOsmDownload(area, async () => { stopOsmDownload(); return [road] })
  await idle()
  assert.equal(osmStatus().completed, 1)
  let retries = 0
  let pauses = 0
  startOsmDownload(area, async () => {
    if (retries++ === 0) throw new OverpassUnavailable('HTTP 504')
    return [road]
  }, async () => { pauses++ })
  await idle()
  assert.equal(pauses, 1)
  assert.equal(retries, 2)
  assert.deepEqual(osmStatus().loadedDistrict, area)
  assert.equal(openDatabase().prepare('SELECT COUNT(*) FROM osm_way').pluck().get(), 1)
  // Старые номера ячеек: три сохранены, а между ними и после них есть пробелы.
  const district = { minLat: 56, minLng: 60, maxLat: 56.4, maxLng: 61 }
  const db = openDatabase()
  const checkpoint = db.prepare('INSERT INTO osm_download_part (district, part, ways) VALUES (?, ?, ?)')
  for (const part of [0, 2, 4]) checkpoint.run(JSON.stringify(district), part, '[]')
  const queries: string[] = []
  startOsmDownload(district, async bounds => {
    queries.push(bounds)
    return []
  })
  await idle()
  assert.deepEqual(queries, ['56,60.25,56.2,60.5', '56,60.75,56.2,61', '56.2,60.25,56.4,61'])

  const ekb = { minLat: 56.37, minLng: 60.14, maxLat: 57.06, maxLng: 61.12 }
  const whole: string[] = []
  const ekbRoad = way('10', [60.2, 56.38], [60.21, 56.39])
  const started = startOsmDownload(ekb, async bounds => { whole.push(bounds); return [ekbRoad] })
  assert.equal(started.requestingDistrict, true)
  await idle()
  assert.deepEqual(whole, ['56.37,60.14,57.06,61.12'])
  assert.deepEqual(osmStatus().loadedDistrict, ekb)
  assert.equal(osmStatus().requestingDistrict, false)
  assert.equal(db.prepare('SELECT osm_id FROM osm_way').pluck().get(), '10')

  for (let part = 0; part < 10; part++) {
    checkpoint.run(JSON.stringify(ekb), part, JSON.stringify(part === 0 ? [ekbRoad] : []))
  }
  const remaining: number[][] = []
  const resumed = startOsmDownload(ekb, async bounds => { remaining.push(bounds.split(',').map(Number)); return [] })
  assert.equal(resumed.requestingDistrict, false)
  assert.equal(resumed.completed, 10)
  assert.equal(resumed.total, 16)
  await idle()
  assert.deepEqual(remaining.map(box => box.map(n => Number(n.toFixed(5)))), [
    [56.715, 60.63, 56.8875, 61.12], [56.8875, 60.14, 57.06, 61.12]
  ])
  assert.equal(osmStatus().completed, 0)
  assert.equal(db.prepare('SELECT osm_id FROM osm_way').pluck().get(), '10')

  const small = { minLat: 56, minLng: 60, maxLat: 56.1, maxLng: 60.2 }
  const smallQueries: string[] = []
  startOsmDownload(small, async bounds => {
    smallQueries.push(bounds)
    if (smallQueries.length === 1) throw new OverpassUnavailable('HTTP 504')
    return []
  })
  await idle()
  assert.deepEqual(smallQueries, ['56,60,56.1,60.2', '56,60,56.1,60.1', '56,60.1,56.1,60.2'])
  checkpoint.run(JSON.stringify(small), 0, JSON.stringify([road]))
  let legacyRequests = 0
  startOsmDownload(small, async () => { legacyRequests++; return [] })
  await idle()
  assert.equal(legacyRequests, 0)
  assert.equal(db.prepare('SELECT osm_id FROM osm_way').pluck().get(), '1')

  const row = { minLat: 56, minLng: 60, maxLat: 56.1, maxLng: 61 }
  const calls: string[] = []
  startOsmDownload(row, async bounds => {
    calls.push(bounds)
    if (calls.length === 1) throw new OverpassUnavailable('HTTP 504')
    if (calls.length === 3) throw new Error('обрыв')
    return [road]
  }, async () => {})
  await idle()
  assert.equal(osmStatus().completed, 2)
  assert.deepEqual(osmStatus().loadedDistrict, small)
  startOsmDownload(row, async bounds => { calls.push(bounds); return [] })
  await idle()
  assert.deepEqual(calls, ['56,60,56.1,61', '56,60,56.1,60.5', '56,60.5,56.1,61', '56,60.5,56.1,61'])
  assert.deepEqual(osmStatus().loadedDistrict, row)
  assert.equal(db.prepare('SELECT count(*) FROM osm_way').pluck().get(), 1)
  const id = createEmptyRoute({name:'Дорога', year:2027, doNotSnap:false})
  drawRouteLine({ routeId:id, existingVariantCount:0, points:[[60,56],[60.002,56]] })
  const initial = openRouteEditor(id)
  const seg = initial.segments[0]
  const base = { segmentId:seg.id, variantId:initial.variants[0].id, expected:seg.geometry.coordinates }
  createSurface({segmentId:seg.id, surface:'asphalt', source:'manual', fromM:10, toM:20})
  const before = getRouteDetails(id)
  const [candidate] = findSnap(seg.id)
  assert.equal(candidate.partial,false)
  assert.deepEqual(getRouteDetails(id),before)
  const saved = editRouteSegment(id,{...base,kind:'applySnap',candidate})
  assert.equal(saved.segments[0].state,'snapped')
  assert.ok(saved.segments[0].surfaces.some(f=>f.source==='manual'))
  assert.ok(saved.segments[0].surfaces.some(f=>f.source==='osm'))
  assert.deepEqual(saved.segments[0].geometry.coordinates,candidate.points)
  replaceOsmWays([{ ...road, surface: 'ground' }])
  assert.deepEqual(getRouteDetails(id).segments, saved.segments)
  const restored = editRouteSegment(id, { ...base, kind: 'resetOsmSurface',
    expected: candidate.points, expectedSurfaceIds: saved.segments[0].surfaces.map(f => f.id) })
  assert.deepEqual(restored.segments[0].surfaces.map(f => [f.surface, f.source]), [['ground','osm']])
  const previous = replayRouteEdit(id,'undo',restored.history.undo!)
  const undone = replayRouteEdit(id,'undo',previous.history.undo!)
  assert.deepEqual(undone.segments,before.segments)
  const parallel = way('2',[60,55.99995],[60.002,55.99995])
  replaceOsmWays([road,parallel])
  assert.deepEqual(findSnap(seg.id).map(c=>c.osmId),['2','1'])
  replaceOsmWays([way('3',[60.1,56],[60.101,56])])
  assert.deepEqual(findSnap(seg.id),[])
  assert.throws(()=>editRouteSegment(id,{...base,kind:'applySnap',candidate}),/изменилось/)
  replaceOsmWays([way('5',[60.001,55.999],[60.001,56.001])])
  assert.deepEqual(findSnap(seg.id),[])
  replaceOsmWays([way('4',[60.0008,56.00005],[60.002,56.00005])])
  const [part] = findSnap(seg.id)
  assert.equal(part.partial,true)
  const result = editRouteSegment(id,{...base,kind:'applySnap',candidate:part})
  assert.deepEqual(result.segments.map(s=>s.state),['not_snapped','snapped'])
  assert.deepEqual(result.variants[0].segmentIds,result.segments.map(s=>s.id))
  replayRouteEdit(id,'undo',result.history.undo!)
  editRouteSegment(id,{...base,kind:'doNotSnap',value:true})
  assert.throws(()=>findSnap(seg.id),/отключена/)
}
