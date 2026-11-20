import assert from 'node:assert/strict'
import { drawingNetwork } from '../src/shared/magneticLine'
import { openDatabase } from '../src/main/database'
import { createEmptyRoute, drawRouteLine } from '../src/main/routeDrawing'
import { getRouteDetails } from '../src/main/routeOverview'
import { openRouteEditor, recordRouteEdit, replayRouteEdit } from '../src/main/routeHistory'
import { createOverpassFetcher, OverpassUnavailable, osmStatus, parseWays, startOsmDownload, stopOsmDownload } from '../src/main/osm/download'
import { createEditorRoadFetcher } from '../src/main/osm/editorRoadFetcher'
import { searchSegmentRoads, segmentCells } from '../src/main/osm/segmentRoads'
import { prefetchRouteRoads } from '../src/main/osm/prefetch'
import { findSnap } from '../src/main/osm/snapping'
import { editRouteSegment } from '../src/main/segmentEditing'
import { createSurface, replaceOsmWays, type OsmWayInput } from '../src/main/repository'
import type { Position } from '../src/shared/model'

function way(id: string, ...points: Position[]): OsmWayInput {
  return { osmId: id, tags: { highway: 'path', name: 'Лесная тропа' }, surface: 'trail', geometry: { type: 'LineString', coordinates: points } }
}
export function testMagneticDrawing() {
  const a: Position = [30, 56], bend: Position = [30.001, 56.001], fork: Position = [30.002, 56]
  const end: Position = [30.003, 56], island: Position = [30.005, 56]
  const ways = [way('11', a, bend, fork), way('12', fork, end), way('13', island, [30.006, 56])]
  replaceOsmWays(ways)
  const network = drawingNetwork(ways.map(w => ({ osmId: w.osmId, coordinates: w.geometry.coordinates })))
  const from = network.nearest(a, 5)!, to = network.nearest(end, 5)!
  const paths = network.pathsFrom(from)
  assert.equal(network.nearest([30.5, 56], 25), undefined)
  assert.equal(paths(network.nearest(island, 5)!), null)
  const steps = paths(to)!.filter((step, i, list) => String(step.point) !== String(i ? list[i-1].point : from.point))
  assert.deepEqual(steps.map(s => s.point), [bend, fork, end])
  const reverse = network.pathsFrom(to)(from)!
  assert.ok(reverse.some(s => s.point === bend))
  const midpoint = network.nearest([30.0025, 56.0001], 25)!
  assert.deepEqual(midpoint.point, [30.0025, 56])
  assert.deepEqual(network.pathsFrom(to)(midpoint)?.map(s => s.point), [midpoint.point])

  const routeId = createEmptyRoute({ name: 'Магнитная линия', year: 2027, doNotSnap: false })
  openRouteEditor(routeId)
  const request = { routeId, existingVariantCount: 0, points: [a, ...steps.map(s => s.point), island],
    edges: [...steps.map(s => s.edge), null] }
  assert.throws(() => drawRouteLine({ ...request, points: [a, end, fork, end, island] }), /Геометрия тропы/)
  assert.equal(getRouteDetails(routeId).nodes.length, 0)
  const result = recordRouteEdit(routeId, () => drawRouteLine(request))
  assert.deepEqual(result.segments.map(s => [s.state, s.osmWayId]), [['snapped', '11'], ['snapped', '12'], ['not_snapped', null]])
  assert.deepEqual(result.segments[0].geometry.coordinates, [a, bend, fork])
  assert.equal(result.segments[0].surfaces[0].surface, 'trail')
  assert.equal(result.segments[0].endNodeId, result.segments[1].startNodeId)
  assert.equal(replayRouteEdit(routeId, 'undo', result.history.undo).variants.length, 0)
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
  const smallBox = '56.8375,60.585,56.8425,60.5925'
  const geometry = { type: 'MultiLineString', coordinates: [road.geometry.coordinates] }
  const feature = { properties: { osm_id: 1, tags: road.tags }, geometry }
  const fromPostpass = createEditorRoadFetcher(async url => {
    const request = new URL(url)
    assert.equal(request.hostname, 'postpass.geofabrik.de')
    assert.match(request.searchParams.get('q')!, /ST_MakeEnvelope\(60.585,56.8375,60.5925,56.8425,4326\)/)
    return JSON.stringify({ type: 'FeatureCollection', features: [feature] })
  })
  assert.deepEqual(await fromPostpass(smallBox, signal), [road])
  const fallbackHosts: string[] = []
  const fallback = createEditorRoadFetcher(async url => {
    const host = new URL(url).hostname
    fallbackHosts.push(host)
    if (host === 'postpass.geofabrik.de') return '{"error":"unavailable"}'
    return '{"elements":[]}'
  })
  assert.deepEqual(await fallback(smallBox, signal), [])
  assert.deepEqual(fallbackHosts, ['postpass.geofabrik.de', 'maps.mail.ru'])
  const empty = createEditorRoadFetcher(async url => {
    assert.equal(new URL(url).hostname, 'postpass.geofabrik.de')
    return '{"type":"FeatureCollection","features":[]}'
  })
  assert.deepEqual(await empty(smallBox, signal), [])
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
  const bound = saved.segments[0]
  const remove = { ...base, kind: 'remove', index: 1, expected: bound.geometry.coordinates }
  const detached = editRouteSegment(id, remove)
  assert.deepEqual(detached.segments[0].geometry.coordinates, candidate.points.filter((_, i) => i !== 1))
  assert.equal(detached.segments[0].state, 'not_snapped')
  assert.equal(detached.segments[0].osmWayId, null)
  assert.deepEqual(detached.segments[0].surfaces, bound.surfaces.filter(f => f.source === 'manual'))
  const reattached = replayRouteEdit(id, 'undo', detached.history.undo!)
  assert.deepEqual(reattached.segments, saved.segments)
  const moved = editRouteSegment(id, { ...remove, kind: 'move', point: [60.0001, 56.0002] })
  assert.equal(moved.segments[0].state, 'snap_outdated')
  const removedStale = editRouteSegment(id, { ...remove, expected: moved.segments[0].geometry.coordinates })
  assert.equal(removedStale.segments[0].state, 'not_snapped')
  assert.equal(removedStale.segments[0].osmWayId, null)
  const undoStale = replayRouteEdit(id, 'undo', removedStale.history.undo!)
  assert.deepEqual(undoStale.segments, moved.segments)
  assert.deepEqual(replayRouteEdit(id, 'undo', undoStale.history.undo!).segments, saved.segments)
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
  // Магнит позволяет вручную выбрать и четвёртую параллельную тропу.
  replaceOsmWays([road, parallel, way('6', [60,56.00014], [60.002,56.00014]), way('7', [60,56.00018], [60.002,56.00018])])
  const fourth = findSnap(seg.id)[3]
  assert.equal(fourth.osmId, '7')
  const picked = editRouteSegment(id, { ...base, kind: 'applySnap', candidate: fourth })
  assert.equal(picked.segments[0].osmWayId, '7')
  assert.deepEqual(replayRouteEdit(id, 'undo', picked.history.undo!).segments, before.segments)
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
  // За пределами района настроек сохраняются и дороги, и успешно проверенные пустые ячейки.
  const line: Position[] = [[30.005, 59.005], [30.035, 59.005]]
  const cityRoad = way('500', ...line)
  const localRoute = createEmptyRoute({ name: 'За пределами района', year: 2027, doNotSnap: false })
  const drawn = drawRouteLine({ routeId: localRoute, existingVariantCount: 0, points: line })
  const segmentId = drawn.segments[0].id
  const callsAlong: string[] = []
  const stages: number[] = []
  // Прежняя большая ячейка полностью покрывает мелкую сетку.
  for (const group of ['1500,2950', '1501,2950']) db.prepare('INSERT INTO osm_editor_cell(cell) VALUES (?)').run(group)
  await searchSegmentRoads(segmentId, signal, () => assert.fail('Уже загружено'), async () => { throw new Error('Лишний запрос') })
  db.prepare("DELETE FROM osm_editor_cell WHERE cell IN ('1500,2950','1501,2950')").run()
  const gatewayFailure = new OverpassUnavailable('HTTP 504 / HTTP 502', true)
  const failedBounds: string[] = []
  const retriesShown: boolean[] = []
  const waiting = new AbortController()
  await assert.rejects(searchSegmentRoads(segmentId, waiting.signal, () => {}, async () => {
    throw gatewayFailure
  }, async () => { waiting.abort() }), /abort/i)
  await assert.rejects(searchSegmentRoads(segmentId, signal, status => retriesShown.push(!!status.retrying), async box => {
    failedBounds.push(box)
    throw gatewayFailure
  }, async () => {}), /HTTP 504/)
  assert.equal(failedBounds.length, 2)
  assert.equal(failedBounds[0], failedBounds[1])
  assert.deepEqual(retriesShown, [false, true])
  const attempt = () => searchSegmentRoads(segmentId, signal, p => stages.push(p.completed), async box => {
    callsAlong.push(box)
    if (callsAlong.length === 2) throw new Error('Нет сети')
    return callsAlong.length === 1 ? [cityRoad] : []
  })
  await assert.rejects(attempt(), /Нет сети/)
  assert.equal((await attempt())[0].osmId, cityRoad.osmId)
  assert.deepEqual(callsAlong, ['59.0025,30.0025,59.0075,30.02', '59.0025,30.02,59.0075,30.0375', '59.0025,30.02,59.0075,30.0375'])
  assert.deepEqual(stages, [0, 1, 0])
  assert.deepEqual(osmStatus().loadedDistrict, row)
  replaceOsmWays([road])
  const offline = () => { throw new Error('Лишний сетевой запрос') }
  assert.equal((await searchSegmentRoads(segmentId, signal, offline, offline))[0].osmId, cityRoad.osmId)
  assert.equal(segmentCells(line, 25, { minLat: 59, maxLat: 60, minLng: 30, maxLng: 31 }).size, 0)
  const diagonal = segmentCells([[30.005, 59.005], [30.205, 59.205]], 25, null)
  assert.ok(diagonal.size < 400)
  assert.ok(!diagonal.has('fine:12002,23680'))
  // Проверяем пустой региональный кэш, иначе пропуск запроса снаружи
  // нельзя отличить от попадания в кэш самого района.
  db.prepare('UPDATE osm_meta SET loaded=0, updated_at=NULL, district=NULL WHERE id=1').run()
  const routeOutside = getRouteDetails(localRoute)
  const localDetails = getRouteDetails(id)
  const editorRoute = { ...localDetails, segments: localDetails.segments.map(s => ({ ...s, doNotSnap: false })) }
  let finishDistrict!: (ways: OsmWayInput[]) => void
  const requests: string[] = []
  const fetchRegion = (box: string) => {
    requests.push(box)
    return new Promise<OsmWayInput[]>(resolve => { finishDistrict = resolve })
  }
  prefetchRouteRoads(routeOutside, true, fetchRegion)
  prefetchRouteRoads(routeOutside, false, fetchRegion)
  prefetchRouteRoads({ ...editorRoute, route: { ...editorRoute.route, doNotSnap: true } }, true, fetchRegion)
  assert.deepEqual(requests, [])
  prefetchRouteRoads(editorRoute, true, fetchRegion)
  assert.equal(osmStatus().running, true)
  prefetchRouteRoads(editorRoute, true, fetchRegion)
  assert.deepEqual(requests, ['56,60,56.1,61'])
  finishDistrict([road])
  await idle()
  assert.deepEqual(osmStatus().loadedDistrict, row)
  prefetchRouteRoads(editorRoute, true, offline)
  assert.equal(osmStatus().running, false)
  // Район покрывает линию с допуском, но не всю запрошенную ячейку на границе.
  const edge: Position[] = [[32.006, 58.006], [32.007, 58.006]]
  const narrowDistrict = { minLat: 58.0055, maxLat: 58.0065, minLng: 32.0055, maxLng: 32.0075 }
  const edgeRoad = way('900', ...edge)
  const edgeRoute = createEmptyRoute({ name: 'У границы района', year: 2027, doNotSnap: false })
  const edgeSegment = drawRouteLine({ routeId: edgeRoute, existingVariantCount: 0, points: edge }).segments[0]
  startOsmDownload(narrowDistrict, fetchRegion)
  let failLookup!: (error: Error) => void
  let segmentRequests = 0
  const lookup = searchSegmentRoads(edgeSegment.id, signal, () => {}, async () => {
    segmentRequests++
    return new Promise<OsmWayInput[]>((_, reject) => { failLookup = reject })
  })
  assert.equal(segmentRequests, 1)
  finishDistrict([edgeRoad])
  await idle()
  assert.deepEqual(osmStatus().loadedDistrict, narrowDistrict)
  failLookup(new Error('HTTP 504'))
  assert.equal((await lookup)[0].osmId, edgeRoad.osmId)
  assert.equal(segmentRequests, 1)

}
