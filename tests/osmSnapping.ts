import assert from 'node:assert/strict'
import { net } from 'electron'
import { drawingNetwork } from '../src/shared/magneticLine'
import { closeDatabase, openDatabase } from '../src/main/database'
import { createEmptyRoute, drawRouteLine } from '../src/main/routeDrawing'
import { getRouteDetails } from '../src/main/routeOverview'
import { openRouteEditor, recordRouteEdit, replayRouteEdit } from '../src/main/routeHistory'
import { createOverpassFetcher, OverpassUnavailable, osmStatus, parseWays, startOsmDownload, stopOsmDownload } from '../src/main/osm/download'
import { createEditorRoadFetcher } from '../src/main/osm/editorRoadFetcher'
import { searchSegmentRoads, segmentCells } from '../src/main/osm/segmentRoads'
import { prefetchRouteRoads } from '../src/main/osm/prefetch'
import { manageRoute } from '../src/main/routeManagement'
import { findSnap } from '../src/main/osm/snapping'
import { editRouteSegment } from '../src/main/segmentEditing'
import { listOsmWaysInBounds, createSurface, replaceOsmWays, setVariantSegments, updateVariant, type OsmWayInput } from '../src/main/repository'
import type { Position } from '../src/shared/model'

function way(id: string, ...points: Position[]): OsmWayInput {
  return { osmId: id, tags: { highway: 'path', name: 'Лесная тропа' }, surface: 'trail', geometry: { type: 'LineString', coordinates: points } }
}
export function testJoinedTrailSnap() {
  const a: Position = [60, 56], b: Position = [60.0005, 56], c: Position = [60.001, 56], d: Position = [60.0015, 56]
  const trail = [way('31', b, a), { ...way('32', b, c), surface: 'ground' as const }, way('33', d, c)]
  const parallel = way('40', [a[0], 56.00022], [d[0], 56.00022])
  for (const reverse of [false, true]) {
    const points: Position[] = [[a[0], 56.00004], [d[0], 56.00004]]
    if (reverse) points.reverse()
    const routeId = createEmptyRoute({ name: 'Составная тропа', year: 2027, doNotSnap: false })
    const { segments: [segment], variants: [variant] } = drawRouteLine({ routeId, existingVariantCount: 0, points })
    createSurface({ segmentId: segment.id, surface: 'asphalt', source: 'manual', fromM: 25, toM: 70 })
    const before = openRouteEditor(routeId)
    replaceOsmWays([...trail, parallel])
    const [nearest, road] = findSnap(segment.id)
    assert.equal(road.osmId, '40')
    assert.equal(nearest.partial, false)
    const ids = (reverse ? [...trail].reverse() : trail).map(w => w.osmId)
    assert.deepEqual(nearest.parts?.map(p => p.osmId), ids)
    const edit = { kind: 'applySnap', segmentId: segment.id, variantId: variant.id, expected: points, candidate: nearest }
    const saved = editRouteSegment(routeId, edit)
    assert.equal(saved.segments.length, 1)
    assert.deepEqual(saved.nodes.map(n => n.id), before.nodes.map(n => n.id))
    assert.deepEqual(saved.variants[0].segmentIds, [segment.id])
    const bound = saved.segments[0]
    closeDatabase()
    assert.deepEqual(getRouteDetails(routeId).segments, saved.segments)
    assert.deepEqual(bound.osmWayParts?.map(p => p.osmId), ids)
    assert.equal(bound.osmWayParts?.at(-1)?.endFraction, 1)
    assert.deepEqual(bound.surfaces.map(f => [f.surface, f.source]), [['trail', 'osm'], ['asphalt', 'manual'], ['trail', 'osm']])
    const reset = editRouteSegment(routeId, { ...edit, expected: bound.geometry.coordinates,
      kind: 'resetOsmSurface', expectedSurfaceIds: bound.surfaces.map(f => f.id) })
    const ranges = reset.segments[0].surfaces
    assert.deepEqual(ranges.map(f => f.surface), ['trail', 'ground', 'trail'])
    assert.equal(ranges[0].toM, ranges[1].fromM)
    assert.equal(ranges[1].toM, ranges[2].fromM)
    const split = editRouteSegment(routeId, { ...edit, expected: bound.geometry.coordinates, kind: 'split',
      index: 1, point: bound.geometry.coordinates[1] })
    assert.deepEqual(split.segments.flatMap(s => s.osmWayParts?.map(p => p.osmId) ?? [s.osmWayId]), ids)
    replayRouteEdit(routeId, 'undo', split.history.undo!)
    replayRouteEdit(routeId, 'undo', reset.history.undo!)
    assert.deepEqual(replayRouteEdit(routeId, 'undo', saved.history.undo!).segments, before.segments)
    replaceOsmWays([trail[0], trail[2], parallel])
    assert.throws(() => editRouteSegment(routeId, edit), /Предложение изменилось/)
    assert.ok(findSnap(segment.id).every(candidate => !candidate.parts))
  }
}

export function testSnapAroundCorner() {
  const start: Position = [60, 56], turn: Position = [60, 56.0015], finish: Position = [60.003, 56.0015]
  const vertical = way('71', start, turn, [60, 56.002])
  const horizontal = way('72', [59.9995, turn[1]], turn, finish)
  const shortcut = way('73', start, finish)
  const points: Position[] = [[start[0], start[1] + 0.00003], turn, [finish[0] - 0.0001, finish[1]]]
  const routeId = createEmptyRoute({ name: 'Поворот у перекрёстка', year: 2027, doNotSnap: false })
  const { segments: [segment], variants: [variant] } = drawRouteLine({ routeId, existingVariantCount: 0, points })
  const before = openRouteEditor(routeId)
  replaceOsmWays([vertical, horizontal, shortcut])
  const [candidate] = findSnap(segment.id)
  assert.equal(candidate.partial, false)
  assert.deepEqual(candidate.parts?.map(part => part.osmId), ['71', '72'])
  assert.ok(candidate.points.some(p => p[0] === turn[0] && p[1] === turn[1]))
  const saved = editRouteSegment(routeId, { kind: 'applySnap', segmentId: segment.id, variantId: variant.id,
    expected: points, candidate })
  assert.equal(saved.segments.length, 1)
  assert.deepEqual(saved.segments[0].osmWayParts?.map(p => p.osmId), ['71', '72'])
  assert.deepEqual(replayRouteEdit(routeId, 'undo', saved.history.undo).segments, before.segments)
  // Геометрическое пересечение без общей вершины OSM не даёт перехода.
  replaceOsmWays([vertical, way('72', [59.9995, turn[1]], finish), shortcut])
  const partial = findSnap(segment.id)
  assert.ok(partial.length > 0 && partial.every(c => c.partial))
}

export function testSnapTrailBoundary() {
  const start: Position = [60, 56], turn: Position = [60, 56.0015], exit: Position = [60.003, 56.0015]
  const forest: Position = [60.003, 56.003]
  const beforeRoad: Position = [59.998, 56]
  replaceOsmWays([way('201', start, turn, [60, 56.002]), way('202', turn, exit)])
  for (const points of [[start, turn, exit, forest], [forest, exit, turn, start], [beforeRoad, start, turn, exit, forest]]) {
    const routeId = createEmptyRoute({ name: 'Из тропы в лес', year: 2027, doNotSnap: false })
    const { segments: [segment], variants: [variant] } = drawRouteLine({ routeId, points, existingVariantCount: 0 })
    const before = openRouteEditor(routeId)
    const candidate = findSnap(segment.id).find(c => c.parts?.length === 2)!
    assert.ok(candidate?.partial)
    const saved = editRouteSegment(routeId, { kind: 'applySnap', segmentId: segment.id, variantId: variant.id,
      expected: points, candidate })
    const bound = saved.segments.filter(s => s.state === 'snapped')
    assert.equal(bound.length, 1)
    assert.equal(saved.snapResult?.segmentId, bound[0].id)
    assert.equal(saved.snapResult?.snappedM, bound[0].lengthM)
    const totalM = saved.segments.reduce((sum, s) => sum + s.lengthM!, 0)
    assert.ok(Math.abs(saved.snapResult!.totalM - totalM) < 0.01)
    assert.ok(Math.abs(candidate.lengthM - totalM) < 0.01)
    assert.deepEqual(candidate.adjacentLines, saved.segments.filter(s => s.state !== 'snapped').map(s => s.geometry))
    assert.equal(saved.segments.length, points.length === 5 ? 3 : 2)
    assert.deepEqual(bound[0].geometry.coordinates, points[0] === forest ? [exit, turn, start] : [start, turn, exit])
    assert.ok(saved.nodes.some(n => n.lng === exit[0] && n.lat === exit[1]))
    assert.ok(!saved.nodes.some(n => n.lng === turn[0] && n.lat === turn[1]))
    const restored = replayRouteEdit(routeId, 'undo', saved.history.undo!)
    assert.deepEqual(restored.nodes, before.nodes)
    assert.deepEqual(restored.segments, before.segments)
  }
}

export function testSnapEndpoints() {
  const a: Position = [60, 56], b: Position = [60.002, 56]
  const start: Position = [60, 56.00001], finish: Position = [60.002, 56.00001]
  // Геометрия прежней привязки содержит и исходные концы, и их проекции.
  const legacy = [start, a, b, finish]
  const routeId = createEmptyRoute({ name: 'Концы на тропе', year: 2027, doNotSnap: false })
  const { segments: [segment], variants: [variant] } = drawRouteLine({ routeId, existingVariantCount: 0, points: legacy })
  const fork = drawRouteLine({ routeId, existingVariantCount: 1, points: [finish, [60.003, 56.001]],
    branch: { nodeId: segment.endNodeId, variantId: variant.id, index: 1 } })
  const branch = fork.segments[1]
  replaceOsmWays([way('81', a, b)])
  const before = openRouteEditor(routeId)
  const edit = (expected: Position[]) => editRouteSegment(routeId, { kind: 'applySnap', segmentId: segment.id,
    variantId: variant.id, expected, candidate: findSnap(segment.id)[0] })
  const saved = edit(legacy)
  assert.deepEqual(saved.segments[0].geometry.coordinates, [a, b])
  assert.deepEqual(saved.nodes.map(n => [n.lng, n.lat]), [a, b, branch.geometry.coordinates[1]])
  assert.deepEqual(saved.segments[1].geometry.coordinates[0], b)
  const repeated = edit([a, b])
  assert.deepEqual(repeated.nodes, saved.nodes)
  assert.deepEqual(repeated.segments.map(s => s.geometry), saved.segments.map(s => s.geometry))
  if (saved.history.undo !== repeated.history.undo) replayRouteEdit(routeId, 'undo', repeated.history.undo!)
  const undo = replayRouteEdit(routeId, 'undo', saved.history.undo!)
  assert.deepEqual(undo.nodes, before.nodes)
  assert.deepEqual(undo.segments, before.segments)

  assert.deepEqual(findSnap(segment.id)[0].adjacentLines, [saved.segments[1].geometry])
  const excluded = editRouteSegment(routeId, { kind: 'doNotSnap', value: true, segmentId: branch.id,
    variantId: fork.variants[1].id, expected: branch.geometry.coordinates })
  const protectedChoice = findSnap(segment.id)[0]
  const bound = edit(legacy)
  assert.deepEqual(bound.segments.find(s => s.id === branch.id), excluded.segments.find(s => s.id === branch.id))
  assert.deepEqual(protectedChoice.adjacentLines, bound.segments.filter(s => s.id !== branch.id && s.state !== 'snapped').map(s => s.geometry))
  replayRouteEdit(routeId, 'undo', bound.history.undo)
  replayRouteEdit(routeId, 'undo', excluded.history.undo)

  // Соседняя утверждённая ветвь закрепляет общий узел.
  // Утверждаем отдельную ветвь без общего префикса.
  setVariantSegments(fork.variants[1].id, [branch.id])
  updateVariant(fork.variants[1].id, { status: 'approved' })
  const protectedSnap = edit(legacy)
  const connector = protectedSnap.segments[2]
  assert.deepEqual(protectedSnap.segments[0].geometry.coordinates, [a, b])
  assert.deepEqual(connector.geometry.coordinates, [b, finish])
  assert.equal(connector.endNodeId, branch.startNodeId)
  assert.equal(connector.state, 'not_snapped')
  assert.deepEqual(connector.surfaces, [])
  assert.deepEqual(protectedSnap.variants[0].segmentIds, [segment.id, connector.id])
  assert.equal(protectedSnap.variants[1].status, 'approved')
  assert.deepEqual(protectedSnap.segments[1], branch)
}

export function testSnapSharedAnchors() {
  const a: Position = [60, 56], b: Position = [60.002, 56], c: Position = [60.004, 56], d: Position = [60.006, 56]
  const mid: Position = [60.003, 56.00003]
  for (const anchoredFinish of [false, true]) {
    const routeId = createEmptyRoute({ name: 'Общий узел', year: 2027, doNotSnap: false })
    const offset = 0.00008
    const roadStart: Position = [b[0], b[1] + offset], roadEnd: Position = [c[0], c[1] + offset]
    replaceOsmWays([way('41', a, b), way('42', roadStart, roadEnd), way('43', c, d)])
    openRouteEditor(routeId)
    const root = drawRouteLine({ routeId, existingVariantCount: 0, points: [a, b, mid, c, d] })
    const variantId = root.variants[0].id
    const splitAt = (segment: typeof root.segments[number], index: number) => editRouteSegment(routeId, {
      kind: 'split', variantId, segmentId: segment.id, expected: segment.geometry.coordinates,
      index, point: segment.geometry.coordinates[index]
    })
    const [, rest] = splitAt(root.segments[0], 1).segments
    const [first, middle, last] = splitAt(rest, 2).segments
    const attach = (segment: typeof first, osmId: string) => editRouteSegment(routeId, {
      kind: 'applySnap', variantId, segmentId: segment.id, expected: segment.geometry.coordinates,
      candidate: findSnap(segment.id, osmId)[0]
    })
    attach(first, '41')
    if (anchoredFinish) attach(last, '43')
    const before = openRouteEditor(routeId)
    const shift = editRouteSegment(routeId, { kind: 'shift', variantId, segmentId: middle.id,
      expected: middle.geometry.coordinates, offset: [0, offset] })
    assert.deepEqual(shift.segments[0], before.segments[0])
    assert.deepEqual(shift.segments[1].geometry.coordinates, [b, [mid[0], mid[1] + offset], anchoredFinish ? c : roadEnd])
    if (anchoredFinish) assert.deepEqual(shift.segments[2], before.segments[2])
    else assert.deepEqual(shift.segments[2].geometry.coordinates, [roadEnd, d])
    replayRouteEdit(routeId, 'undo', shift.history.undo!)
    const matched = attach(middle, '42')
    const path = matched.variants[0].segmentIds.map(id => matched.segments.find(s => s.id === id)!)
    assert.deepEqual(path[0], before.segments[0])
    assert.deepEqual(path[1].geometry.coordinates, [b, roadStart])
    assert.equal(path[1].state, 'not_snapped')
    assert.deepEqual(path[1].surfaces, [])
    assert.deepEqual(path[2].geometry.coordinates, [roadStart, roadEnd])
    assert.equal(path[2].osmWayId, '42')
    assert.equal(path[2].surfaces[0].toM, path[2].lengthM)
    assert.equal(path[0].endNodeId, path[1].startNodeId)
    assert.equal(path[1].endNodeId, path[2].startNodeId)
    if (anchoredFinish) {
      assert.deepEqual(path[3].geometry.coordinates, [roadEnd, c])
      assert.equal(path[3].state, 'not_snapped')
      assert.deepEqual(path[4], before.segments[2])
    } else assert.deepEqual(path[3].geometry.coordinates, [roadEnd, d])
    assert.throws(() => editRouteSegment(routeId, { kind: 'shift', variantId, segmentId: path[1].id,
      expected: path[1].geometry.coordinates, offset: [0, offset] }), /закреплён/)
    const undo = replayRouteEdit(routeId, 'undo', matched.history.undo!)
    assert.deepEqual(undo.nodes, before.nodes)
    assert.deepEqual(undo.segments, before.segments)
    assert.deepEqual(replayRouteEdit(routeId, 'redo', undo.history.redo!).segments, matched.segments)
  }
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
  assert.deepEqual(result.segments.map(s => [s.state, s.osmWayId]), [['snapped', '11'], ['not_snapped', null]])
  assert.deepEqual(result.segments[0].geometry.coordinates, [a, bend, fork, end])
  assert.deepEqual(result.segments[0].osmWayParts?.map(p => p.osmId), ['11', '12'])
  assert.deepEqual(result.segments[0].surfaces.map(f => f.surface), ['trail'])
  assert.equal(result.segments[0].endNodeId, result.segments[1].startNodeId)
  assert.equal(replayRouteEdit(routeId, 'undo', result.history.undo).variants.length, 0)
}

async function idle() {
  for (let i = 0; i < 100 && osmStatus().running; i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(osmStatus().running, false)
}
export async function testDistrictDisconnect() {
  const district = { minLat: 56, minLng: 60, maxLat: 56.15, maxLng: 60.1 }
  const road = way('7', [60, 56], [60.01, 56.01])
  startOsmDownload(district, async () => [road])
  await idle()
  const before = osmStatus()
  const wasOnline = net.isOnline
  let calls = 0
  try {
    const disconnect = createOverpassFetcher(async () => {
      calls++
      net.isOnline = () => false
      throw new Error('Соединение прервано')
    })
    startOsmDownload(district, disconnect)
    await idle()
    assert.equal(calls, 1)
    assert.match(osmStatus().error ?? '', /интернет/i)
    assert.deepEqual(osmStatus().loadedDistrict, before.loadedDistrict)
    assert.equal(osmStatus().updatedAt, before.updatedAt)
    assert.equal(listOsmWaysInBounds(district)[0].osmId, road.osmId)
  } finally {
    net.isOnline = wasOnline
  }
  startOsmDownload(district, async () => [])
  await idle()
  assert.equal(osmStatus().error, null)
  assert.deepEqual(listOsmWaysInBounds(district), [])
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
  assert.equal(detached.segments[0].state, 'snap_outdated')
  assert.equal(detached.segments[0].osmWayId, null)
  const manual = bound.surfaces.find(f => f.source === 'manual')!
  const afterRemoval = detached.segments[0]
  assert.deepEqual(afterRemoval.surfaces.map(f => f.id), [manual.id])
  assert.ok(Math.abs(afterRemoval.surfaces[0].fromM / afterRemoval.lengthM - manual.fromM / bound.lengthM) < 1e-10)
  assert.ok(Math.abs(afterRemoval.surfaces[0].toM / afterRemoval.lengthM - manual.toM / bound.lengthM) < 1e-10)
  const reattached = replayRouteEdit(id, 'undo', detached.history.undo!)
  assert.deepEqual(reattached.segments, saved.segments)
  const moved = editRouteSegment(id, { ...remove, kind: 'move', point: [60.0001, 56.0002] })
  assert.equal(moved.segments[0].state, 'snap_outdated')
  const skip = { ...base, expected: moved.segments[0].geometry.coordinates, kind: 'doNotSnap' }
  const retained = moved.segments[0].surfaces.filter(f => f.source === 'manual')
  assert.ok(moved.segments[0].surfaces.some(f => f.source === 'osm'))
  assert.deepEqual(retained.map(f => f.id), [manual.id])
  const excluded = editRouteSegment(id, { ...skip, value: true })
  assert.deepEqual(excluded.segments[0], {
    ...moved.segments[0], surfaces: retained, doNotSnap: true, state: 'not_snapped', osmWayId: null, updatedAt: excluded.segments[0].updatedAt
  })
  assert.throws(() => findSnap(seg.id), /отключена/)
  const allowed = editRouteSegment(id, { ...skip, value: false })
  assert.equal(allowed.segments[0].state, 'not_snapped')
  const undoAllowed = replayRouteEdit(id, 'undo', allowed.history.undo!)
  const undoSkip = replayRouteEdit(id, 'undo', undoAllowed.history.undo!)
  assert.deepEqual(undoSkip.segments, moved.segments)
  const removedStale = editRouteSegment(id, { ...remove, expected: moved.segments[0].geometry.coordinates })
  assert.equal(removedStale.segments[0].state, 'snap_outdated')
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
  // По отклонению в список попадают только три ближайшие тропы.
  replaceOsmWays([road, parallel, way('6', [60,56.00014], [60.002,56.00014]), way('7', [60,56.00018], [60.002,56.00018])])
  const choices = findSnap(seg.id)
  assert.deepEqual(choices.map(c => c.osmId), ['2', '1', '6'])
  const picked = editRouteSegment(id, { ...base, kind: 'applySnap', candidate: choices[2] })
  assert.equal(picked.segments[0].osmWayId, '6')
  assert.deepEqual(replayRouteEdit(id, 'undo', picked.history.undo!).segments, before.segments)
  replaceOsmWays([way('3',[60.1,56],[60.101,56])])
  assert.deepEqual(findSnap(seg.id),[])
  assert.throws(()=>editRouteSegment(id,{...base,kind:'applySnap',candidate}),/изменилось/)
  replaceOsmWays([way('5',[60.001,55.999],[60.001,56.001])])
  assert.deepEqual(findSnap(seg.id),[])
  const closerPart = way('4', [60.0008,56.00005], [60.002,56.00005])
  replaceOsmWays([closerPart, way('8', [60,56.00019], [60.002,56.00019])])
  const [part, full] = findSnap(seg.id)
  assert.ok(part.deviationM < full.deviationM)
  assert.equal(full.partial, false)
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

export function testRouteSnapFlag() {
  const routeId = createEmptyRoute({ name: 'Запрет привязки маршрута', year: 2027, doNotSnap: true })
  const a: Position = [60, 56], b: Position = [60.002, 56], c: Position = [60.004, 56]
  const draft = drawRouteLine({ routeId, points: [a, b], existingVariantCount: 0 })
  const variantId = draft.variants[0].id, first = draft.segments[0]
  const extended = drawRouteLine({ routeId, points: [b, c], existingVariantCount: 1,
    branch: { nodeId: first.endNodeId, variantId, index: 1, extend: true } })
  const second = extended.segments[1]
  replaceOsmWays([way('90', a, b, c)])
  openRouteEditor(routeId)
  assert.throws(() => findSnap(first.id), /отключена/)
  manageRoute(routeId, { kind: 'doNotSnap', value: false })
  editRouteSegment(routeId, { kind: 'doNotSnap', value: true, segmentId: second.id, variantId, expected: [b, c] })
  manageRoute(routeId, { kind: 'doNotSnap', value: true })
  manageRoute(routeId, { kind: 'doNotSnap', value: false })
  closeDatabase()
  assert.equal(findSnap(first.id)[0].osmId, '90')
  assert.throws(() => findSnap(second.id), /отключена/)
}

export function testRingSnap() {
  const a: Position = [60.7, 56.82], b: Position = [60.703, 56.82]
  const c: Position = [b[0], 56.822], d: Position = [a[0], c[1]]
  const middle: Position = [(a[0] + b[0]) / 2, a[1]]
  const ring = [a, b, c, d, a]
  for (const ways of [[way('91', ...ring)], [way('92', a, b, c), way('93', c, d, a)]]) {
    replaceOsmWays(ways)
    for (const points of [ring, [middle, a, d, c, b, middle], [d, a, middle]]) {
      const routeId = createEmptyRoute({ name: 'Кольцевая тропа', year: 2027, doNotSnap: false })
      const draft = drawRouteLine({ routeId, points, existingVariantCount: 0 })
      const segment = draft.segments[0]
      openRouteEditor(routeId)
      const candidate = findSnap(segment.id).find(choice => !choice.partial)
      assert.ok(candidate)
      assert.deepEqual(candidate.points, points)
      const saved = editRouteSegment(routeId, { kind: 'applySnap', candidate, segmentId: segment.id,
        variantId: draft.variants[0].id, expected: points })
      assert.equal(saved.segments.length, 1)
      const bound = saved.segments[0]
      assert.equal(bound.state, 'snapped')
      assert.deepEqual(bound.geometry.coordinates, points)
      assert.ok(Math.abs(bound.surfaces[0].toM - segment.lengthM) < 0.001)
      if (ways.length === 2 && points[0] === middle) {
        assert.deepEqual(bound.osmWayParts?.map(p => p.osmId), ['92', '93', '92'])
      }
      const undo = replayRouteEdit(routeId, 'undo', saved.history.undo)
      assert.deepEqual(undo.segments, draft.segments)
    }
  }
}
