import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { closeDatabase } from '../src/main/database'
import { createNode, createRoute, createSegment, getSegment, updateSegment } from '../src/main/repository/route'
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

function testSharedSegment(): void {
  const userData = mkdtempSync(join(tmpdir(), 'maytrail-routes-test-'))
  try {
    app.setPath('userData', userData)
    const { id: routeId } = createRoute({ name: 'Тестовый маршрут', year: 2026 })
    const start = createNode(routeId, 56.84, 60.59)
    const junction = createNode(routeId, 56.84, 60.61)
    const northEnd = createNode(routeId, 56.85, 60.61)
    const southEnd = createNode(routeId, 56.83, 60.61)

    const shared = createTestSegment(start, junction, [60.6, 56.841])
    const north = createTestSegment(junction, northEnd)
    const south = createTestSegment(junction, southEnd)
    const northVariant = createVariant({ routeId, name: 'Северный вариант' })
    const southVariant = createVariant({ routeId, name: 'Южный вариант' })
    setVariantSegments(northVariant.id, [shared.id, north.id])
    setVariantSegments(southVariant.id, [shared.id, south.id])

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
  } finally {
    closeDatabase()
    rmSync(userData, { recursive: true, force: true })
  }
}

try {
  testSharedSegment()
  console.log('OK: правка общего участка сохраняется в обоих вариантах')
  app.exit(0)
} catch (error) {
  console.error(error)
  app.exit(1)
}
