import { testDistrictDisconnect, testRingSnap, testRouteSnapFlag, testSnapTrailBoundary, testSnapSharedAnchors, testSnapEndpoints, testSnapAroundCorner, testJoinedTrailSnap, testMagneticDrawing, testOsm } from './osmSnapping'
import { testArchiveImport } from './archiveImport'
import { testNeighbourYearSearch, testWholeArchiveSearch, testWholeArchiveSearchDuration } from './archiveSearch'
import { testCompareRouteEditing, testCompareSplitAndAligned } from './compareEditing'
import { testAreaDisconnectAndResume, testDisconnectedMap, testAreaPrefetchTiles, testAreaPrefetchTrails, testInDistrictMigration, testTileGrid, testTrailCache } from './offlineCache'
import { testVariantExport } from './variantExport'
import { testRouteApprovalAndSurface, testSurfaceTravelTime } from './routeApprovalAndSurface'
import { testReversedPartAfterCut, testCutAndReconnect, testRejoinBranch, testExtendFinish, testDeleteFormerFinish, testDirectEdits, testBranchFromLineAndApprovedMove, testForkAndCopy, testSplitSharedReversed } from './routeTopology'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, net } from 'electron'
import { createEmptyRoute, drawRouteLine } from '../src/main/routeDrawing'
import { openRouteEditor, recordRouteEdit, replayRouteEdit } from '../src/main/routeHistory'
import { editRouteSegment } from '../src/main/segmentEditing'
import { getRouteDetails } from '../src/main/routeOverview'
import { closeDatabase, openDatabase } from '../src/main/database'
import {
  createNode,
  createRoute,
  createSegment,
  findSegmentsInBounds,
  getSegment,
  listNodesByRoute,
  moveNode,
  updateSegment
} from '../src/main/repository/route'
import { createVariant, listVariantSegments, setVariantSegments } from '../src/main/repository/variant'
import { polylineMidpoint } from '../src/shared/distance'
import type { LineString, Node, Position } from '../src/shared/model'

function createTestSegment(start: Node, end: Node, ...points: Position[]) {
  return createSegment({
    routeId: start.routeId,
    startNodeId: start.id,
    endNodeId: end.id,
    geometry: {
      type: 'LineString',
      coordinates: [[start.lng, start.lat], ...points, [end.lng, end.lat]]
    }
  })
}

async function withTestDatabase(test: () => void | Promise<void>): Promise<void> {
  const userData = mkdtempSync(join(tmpdir(), 'maytrail-routes-test-'))
  try {
    app.setPath('userData', userData)
    await test()
  } finally {
    closeDatabase()
    rmSync(userData, { recursive: true, force: true })
  }
}

function createSharedRoute() {
  const { id: routeId } = createRoute({ name: 'Тестовый маршрут', year: 2026 })
  const start = createNode(routeId, 56.84, 60.59)
  const junction = createNode(routeId, 56.84, 60.61)
  const northEnd = createNode(routeId, 56.85, 60.61)
  const southEnd = createNode(routeId, 56.83, 60.61)

  const shared = createTestSegment(start, junction, [60.6, 56.841])
  const north = createTestSegment(junction, northEnd, [60.61, 56.845])
  const south = createTestSegment(junction, southEnd, [60.61, 56.835])
  const northVariant = createVariant({ routeId, name: 'Северный вариант' })
  const southVariant = createVariant({ routeId, name: 'Южный вариант' })
  setVariantSegments(northVariant.id, [shared.id, north.id])
  setVariantSegments(southVariant.id, [shared.id, south.id])

  return { routeId, start, junction, northEnd, shared, north, south, northVariant, southVariant }
}

function testSharedSegment(): void {
  const { start, junction, shared, north, south, northVariant, southVariant } = createSharedRoute()
  const editedGeometry: LineString = {
    type: 'LineString',
    coordinates: [[start.lng, start.lat], [60.6, 56.843], [junction.lng, junction.lat]]
  }
  updateSegment(shared.id, { geometry: editedGeometry })
  closeDatabase()

  for (const [variant, tail] of [[northVariant, north], [southVariant, south]] as const) {
    const geometries = listVariantSegments(variant.id).map(({ segmentId }) => getSegment(segmentId)?.geometry)
    assert.deepEqual(
      geometries,
      [editedGeometry, tail.geometry],
      `Геометрия варианта «${variant.name}» после открытия БД`
    )
  }
}

function testMoveSharedNode(): void {
  const { routeId, start, junction, northEnd, shared, north, south } = createSharedRoute()
  const unrelated = createTestSegment(start, northEnd)
  const loop = createTestSegment(junction, junction, [60.62, 56.84])
  const movedPoint: Position = [60.64, 56.842]
  const [lng, lat] = movedPoint

  updateSegment(shared.id, { lengthM: 1300 })
  assert.deepEqual(moveNode(junction.id, lat, lng), { ...junction, lat, lng })
  closeDatabase()

  const nodes = listNodesByRoute(routeId)
  assert.deepEqual(nodes.find(node => node.id === junction.id), { ...junction, lat, lng })
  const movedShared = getSegment(shared.id)
  assert.deepEqual(
    movedShared?.geometry.coordinates,
    [...shared.geometry.coordinates.slice(0, -1), movedPoint],
    'Конец общего участка после переноса узла'
  )
  for (const segment of [north, south]) {
    assert.deepEqual(getSegment(segment.id)?.geometry.coordinates, [movedPoint, ...segment.geometry.coordinates.slice(1)])
  }
  assert.deepEqual(getSegment(loop.id)?.geometry.coordinates, [movedPoint, loop.geometry.coordinates[1], movedPoint])
  assert.deepEqual(getSegment(unrelated.id), unrelated)
  assert.ok(movedShared?.lengthM && movedShared.lengthM > 1300, 'Длина общего участка после переноса узла')

  const nearbySegments = findSegmentsInBounds({ minLng: lng, maxLng: lng, minLat: lat, maxLat: lat })
  assert.deepEqual(
    nearbySegments.map(segment => segment.id).sort((a, b) => a - b),
    [shared.id, north.id, south.id, loop.id],
    'Связанные участки находятся по новым координатам узла'
  )
}

function testFirstLine(): void {
  const routeId = createEmptyRoute({ name: ' Первая линия ', year: 2028, doNotSnap: true })
  const points: Position[] = [[60.60, 56.84], [60.61, 56.85], [60.62, 56.84]]
  const request = { routeId, existingVariantCount: 0, points }
  const empty = getRouteDetails(routeId)
  assert.equal(empty.route.name, 'Первая линия')
  assert.equal(empty.route.year, 2028)
  assert.equal(empty.variants.length, 0)
  assert.throws(() => drawRouteLine({ ...request, points: [points[0]] }))

  const db = openDatabase()
  db.exec("CREATE TEMP TRIGGER fail_link BEFORE INSERT ON variant_segment BEGIN SELECT RAISE(ABORT, 'test rollback'); END")
  assert.throws(() => drawRouteLine(request), /test rollback/)
  assert.deepEqual(getRouteDetails(routeId), empty)
  db.exec('DROP TRIGGER fail_link')

  const saved = drawRouteLine(request)
  assert.throws(() => drawRouteLine(request), /Список вариантов изменился/)
  closeDatabase()
  assert.deepEqual(getRouteDetails(routeId), saved)
  assert.equal(saved.variants.length, 1)
  assert.equal(saved.variants[0].status, 'draft')
  assert.equal(saved.segments.length, 1)
  const segment = saved.segments[0]
  assert.deepEqual(saved.variants[0].segmentIds, [segment.id])
  assert.deepEqual(segment.geometry.coordinates, points)
  assert.equal(saved.route.doNotSnap, true)
  assert.equal(segment.doNotSnap, false)
  assert.ok(segment.lengthM > 0)
  assert.deepEqual(saved.nodes.map(node => [node.lng, node.lat]), [points[0], points[2]])
  assert.deepEqual([segment.startNodeId, segment.endNodeId], saved.nodes.map(node => node.id))
}

function testGeometryHistory(): void {
  const routeId = createEmptyRoute({ name: 'История', year: 2027, doNotSnap: false })
  openRouteEditor(routeId)
  const points: Position[] = [[60, 57], [60.1, 57.1], [60.2, 57]]
  const drawn = recordRouteEdit(routeId, () => drawRouteLine({ routeId, points, existingVariantCount: 0 }))
  const empty = replayRouteEdit(routeId, 'undo', drawn.history.undo)
  assert.deepEqual([empty.nodes, empty.segments, empty.variants], [[], [], []])
  let current = replayRouteEdit(routeId, 'redo', empty.history.redo)
  assert.deepEqual(current.segments, drawn.segments)
  const id = drawn.segments[0].id
  const variantId = drawn.variants[0].id
  function move(lat: number) {
    return editRouteSegment(routeId, {
      kind: 'move', segmentId: id, variantId, index: 1, point: [60.1, lat],
      expected: current.segments[0].geometry.coordinates
    })
  }
  const baselineNodes = current.nodes
  for (let i = 1; i <= 22; i++) current = move(57 + i / 100)
  assert.deepEqual(current.nodes, baselineNodes)
  assert.notEqual(current.segments[0].lengthM, drawn.segments[0].lengthM)
  for (let i = 22; i > 2; i--) {
    current = replayRouteEdit(routeId, 'undo', current.history.undo)
    assert.deepEqual(current.segments[0].geometry.coordinates[1], [60.1, 57 + (i - 1) / 100])
  }
  assert.equal(current.history.undo, null)
  const redo = current.history.redo
  current = move(57.5)
  assert.equal(current.history.redo, null)
  assert.throws(() => replayRouteEdit(routeId, 'redo', redo))
  assert.throws(() => editRouteSegment(routeId, {
    kind: 'remove', index: 0, segmentId: id, variantId, expected: current.segments[0].geometry.coordinates
  }))
  const removed = editRouteSegment(routeId, {
    kind: 'deleteSegment', segmentId: id, variantId, expected: current.segments[0].geometry.coordinates
  })
  assert.deepEqual([removed.segments, removed.nodes, removed.variants], [[], [], []])
  const db = openDatabase()
  db.exec("CREATE TEMP TRIGGER fail_restore BEFORE INSERT ON segment BEGIN SELECT RAISE(ABORT, 'test undo'); END")
  assert.throws(() => replayRouteEdit(routeId, 'undo', removed.history.undo), /test undo/)
  assert.deepEqual(getRouteDetails(routeId).nodes, [])
  db.exec('DROP TRIGGER fail_restore')
  const restored = replayRouteEdit(routeId, 'undo', removed.history.undo)
  assert.deepEqual(restored.segments, current.segments)
  assert.deepEqual(restored.nodes, baselineNodes)
  assert.deepEqual(restored.variants, current.variants)
  assert.deepEqual(findSegmentsInBounds({ minLng: 60.099, maxLng: 60.101, minLat: 57.499, maxLat: 57.501 }).map(s => s.id), [id])
  closeDatabase()
  assert.deepEqual(getRouteDetails(routeId).segments, current.segments)
}

function testDeleteSharedSegment(): void {
  const { shared, north, south, northVariant, southVariant } = createSharedRoute()
  const routeId = shared.routeId
  const before = openRouteEditor(routeId)
  const saved = editRouteSegment(routeId, {
    kind: 'deleteSegment', segmentId: shared.id, variantId: northVariant.id, expected: shared.geometry.coordinates
  })
  assert.deepEqual(saved.variants.find(v => v.id === northVariant.id)?.segmentIds, [north.id])
  assert.deepEqual(saved.variants.find(v => v.id === southVariant.id)?.segmentIds, [shared.id, south.id])
  assert.deepEqual(saved.nodes, before.nodes)
  assert.deepEqual(saved.segments, before.segments)
  const last = editRouteSegment(routeId, {
    kind: 'deleteSegment', segmentId: north.id, variantId: northVariant.id, expected: north.geometry.coordinates
  })
  assert.deepEqual(last.variants, before.variants.filter(v => v.id === southVariant.id))
  assert.deepEqual(last.segments, before.segments.filter(s => s.id !== north.id))
  const restored = replayRouteEdit(routeId, 'undo', last.history.undo)
  assert.deepEqual(restored.variants, saved.variants)
  assert.deepEqual(replayRouteEdit(routeId, 'undo', restored.history.undo).variants, before.variants)
}

async function run(): Promise<void> {
  // Состояние сети тестового процесса не зависит от подключения машины.
  net.isOnline = () => true
  const midpoint = polylineMidpoint([[0, 0], [0.001, 0], [0.01, 0], [0.01, 0.006]])
  assert.ok(midpoint && Math.abs(midpoint[0] - 0.008) < 1e-8 && midpoint[1] === 0)
  assert.deepEqual(polylineMidpoint([[0, 0], [0.01, 0]]), [0.005, 0])
  await withTestDatabase(testMagneticDrawing)
  await withTestDatabase(testRingSnap)
  await withTestDatabase(testRouteSnapFlag)
  await withTestDatabase(testJoinedTrailSnap)
  await withTestDatabase(testSnapAroundCorner)
  await withTestDatabase(testSnapEndpoints)
  await withTestDatabase(testSnapSharedAnchors)
  await withTestDatabase(testSnapTrailBoundary)
  await withTestDatabase(testDistrictDisconnect)
  await withTestDatabase(testOsm)
  console.log('OK: загрузка OSM по частям, возобновление, офлайн-поиск, выбор, частичная привязка и отмена')
  await withTestDatabase(testTileGrid)
  await withTestDatabase(testTrailCache)
  await withTestDatabase(testInDistrictMigration)
  console.log('OK: кэш троп — состав, очистка вне района и всех данных OSM без потери дорог района')
  await withTestDatabase(testAreaDisconnectAndResume)
  await withTestDatabase(testDisconnectedMap)
  await withTestDatabase(testAreaPrefetchTrails)
  await withTestDatabase(testAreaPrefetchTiles)
  console.log('OK: заблаговременная загрузка области — тропы по частям, привязка без сети, тайлы, лимиты и остановка')
  await withTestDatabase(testArchiveImport)
  console.log('OK: импорт папки, годы, разрывы и дубликаты точек, независимый маршрут из архива')
  await withTestDatabase(testWholeArchiveSearch)
  await withTestDatabase(testWholeArchiveSearchDuration)
  console.log('OK: поиск по всему архиву находит пары, отменяется и укладывается в 30 с на 210 треках')
  await withTestDatabase(testNeighbourYearSearch)
  console.log('OK: поиск по соседнему году находит петлю, у которой финиш идёт по стартовой улице')
  await withTestDatabase(testCompareRouteEditing)
  console.log('OK: в сравнении правится текущий маршрут по архивному ориентиру; утверждённый вариант — с согласия')
  await withTestDatabase(testCompareSplitAndAligned)
  console.log('OK: «Разделить» в сравнении не меняет линию; сдвиг и ручная отметка делают трек выровненным')
  await withTestDatabase(testVariantExport)
  console.log('OK: пакетный экспорт сохраняет варианты, метаданные и разрывы трека; конфликт не меняет предыдущие файлы')
  await withTestDatabase(testSurfaceTravelTime)
  await withTestDatabase(testRouteApprovalAndSurface)
  console.log('OK: смена утверждённого варианта и ручное покрытие общего участка в обратном направлении')
  await withTestDatabase(testBranchFromLineAndApprovedMove)
  console.log('OK: ответвление создаётся одним действием, сдвиг утверждённого варианта требует подтверждения')
  await withTestDatabase(testReversedPartAfterCut)
  await withTestDatabase(testCutAndReconnect)
  await withTestDatabase(testDeleteFormerFinish)
  await withTestDatabase(testDirectEdits)
  console.log('OK: сдвиг узла и участка, удаление развилки, отделение ветвей и восстановление привязок')
  await withTestDatabase(testRejoinBranch)
  await withTestDatabase(testExtendFinish)
  await withTestDatabase(testForkAndCopy)
  console.log('OK: развилка сохраняет общий участок, копия маршрута имеет независимую геометрию')
  await withTestDatabase(testSplitSharedReversed)
  console.log('OK: разделение общего участка сохраняет направление, покрытие и историю')
  await withTestDatabase(testGeometryHistory)
  console.log('OK: 20 шагов истории, повтор, откат ошибки и восстановление пространственного индекса')
  await withTestDatabase(testDeleteSharedSegment)
  console.log('OK: удаление общего участка из варианта сохраняет его в соседнем варианте')
  await withTestDatabase(testFirstLine)
  console.log('OK: первая линия записывается целиком и сохраняется после открытия базы')
  await withTestDatabase(testSharedSegment)
  console.log('OK: правка общего участка сохраняется в обоих вариантах')
  await withTestDatabase(testMoveSharedNode)
  console.log('OK: перенос общего узла сохраняется в геометрии связанных участков')
  app.exit(0)
}

void run().catch(error => {
  console.error(error)
  app.exit(1)
})
