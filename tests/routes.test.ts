import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { closeDatabase } from '../src/main/database'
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

function withTestDatabase(test: () => void): void {
  const userData = mkdtempSync(join(tmpdir(), 'maytrail-routes-test-'))
  try {
    app.setPath('userData', userData)
    test()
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

try {
  withTestDatabase(testSharedSegment)
  console.log('OK: правка общего участка сохраняется в обоих вариантах')
  withTestDatabase(testMoveSharedNode)
  console.log('OK: перенос общего узла сохраняется в геометрии связанных участков')
  app.exit(0)
} catch (error) {
  console.error(error)
  app.exit(1)
}
