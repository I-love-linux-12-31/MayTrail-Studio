import assert from 'node:assert/strict'
import { createEmptyRoute, drawRouteLine } from '../src/main/routeDrawing'
import { openRouteEditor, recordRouteEdit, replayRouteEdit } from '../src/main/routeHistory'
import { manageVariant } from '../src/main/routeManagement'
import { getRouteDetails } from '../src/main/routeOverview'
import { editRouteSegment } from '../src/main/segmentEditing'
import { computeVariantStats, speedsOf, SURFACE_TITLE } from '../src/shared/routeStats'
import { updateSettings, createNode, createSegment, createSurface, createVariant, setVariantSegments } from '../src/main/repository'

export function testRouteApprovalAndSurface() {
  const routeId = createEmptyRoute({ name: 'Покрытие общего участка', year: 2027, doNotSnap: false })
  const first = drawRouteLine({ routeId, existingVariantCount: 0, points: [[60, 57], [60.1, 57]] })
  const [a] = first.variants
  const [shared] = first.segments
  const extra = createNode(routeId, 58, 61)
  const lead = createSegment({ routeId, startNodeId: extra.id, endNodeId: shared.endNodeId,
    geometry: { type: 'LineString', coordinates: [[61, 58], [60.1, 57]] } })
  const b = createVariant({ routeId })
  setVariantSegments(b.id, [lead.id, shared.id])
  const osm = createSurface({ segmentId: shared.id, fromM: 0, toM: shared.lengthM, surface: 'ground', source: 'osm' })
  openRouteEditor(routeId)
  const approve = (id: number, previousId: number | null) => recordRouteEdit(routeId, () =>
    manageVariant(routeId, { kind: 'approve', variantId: id, previousId }))
  approve(a.id, null)
  assert.throws(() => approve(b.id, null), /изменился/)
  const replaced = approve(b.id, a.id)
  assert.deepEqual(replaced.variants.map(v => v.status), ['draft', 'approved'])
  const undo = replayRouteEdit(routeId, 'undo', replaced.history.undo)
  assert.deepEqual(undo.variants.map(v => v.status), ['approved', 'draft'])
  replayRouteEdit(routeId, 'redo', undo.history.redo)
  const insert = { kind: 'insert', index: 1, point: [60.05, 57.001], variantId: a.id, segmentId: shared.id, expected: shared.geometry.coordinates }
  assert.throws(() => editRouteSegment(routeId, insert), /подтвердите/)
  assert.throws(() => editRouteSegment(routeId, { ...insert, confirmedVariantId: a.id }), /подтвердите/)
  const changedFromDraft = editRouteSegment(routeId, { ...insert, confirmedVariantId: b.id })
  assert.equal(changedFromDraft.variants[1].status, 'draft')
  const approvedAgain = replayRouteEdit(routeId, 'undo', changedFromDraft.history.undo)
  assert.deepEqual(approvedAgain.segments, replaced.segments)
  assert.deepEqual(approvedAgain.variants, replaced.variants)
  const request = { kind: 'surface', segmentId: shared.id, variantId: b.id, expected: shared.geometry.coordinates,
    expectedSurfaceIds: [osm.id], surface: 'trail', range: [20, 120] }
  assert.throws(() => editRouteSegment(routeId, request), /утверждённого/)
  assert.throws(() => editRouteSegment(routeId, { ...request, confirmedVariantId: b.id, range: [-10, 50] }), /Границы/)
  assert.equal(getRouteDetails(routeId).variants[1].status, 'approved')
  const changed = editRouteSegment(routeId, { ...request, confirmedVariantId: b.id })
  const fragments = changed.segments.find(s => s.id === shared.id)!.surfaces
  assert.deepEqual(fragments.map(f => [f.fromM, f.toM, f.source, f.surface]), [
    [0, shared.lengthM - 120, 'osm', 'ground'], [shared.lengthM - 120, shared.lengthM - 20, 'manual', 'trail'],
    [shared.lengthM - 20, shared.lengthM, 'osm', 'ground']
  ])
  assert.equal(changed.variants[1].status, 'draft')
  assert.throws(() => editRouteSegment(routeId, request), /уже изменилось/)
  const full = editRouteSegment(routeId, { ...request, expectedSurfaceIds: fragments.map(f => f.id), range: undefined })
  assert.equal(full.segments[0].surfaces.length, 1)
  assert.equal(full.segments[0].surfaces[0].toM, shared.lengthM)
  const bent = editRouteSegment(routeId, { ...insert, point: [60.05, 57.04] })
  const straight = editRouteSegment(routeId, { ...insert, kind: 'move', point: [60.05, 57], expected: bent.segments[0].geometry.coordinates })
  for (const { segments: [segment] } of [bent, straight]) {
    assert.deepEqual(segment.surfaces, [{ ...full.segments[0].surfaces[0], toM: segment.lengthM }])
  }
  assert.ok(bent.segments[0].lengthM > straight.segments[0].lengthM)
  const undoMove = replayRouteEdit(routeId, 'undo', straight.history.undo)
  assert.deepEqual(undoMove.segments, bent.segments)
  const undoInsert = replayRouteEdit(routeId, 'undo', undoMove.history.undo)
  assert.deepEqual(undoInsert.segments, full.segments)
  const partial = replayRouteEdit(routeId, 'undo', undoInsert.history.undo)
  const restored = replayRouteEdit(routeId, 'undo', partial.history.undo)
  assert.deepEqual(restored.segments[0].surfaces, [osm])
  assert.equal(restored.variants[1].status, 'approved')
  const rename = (confirmedVariantId?: number) => recordRouteEdit(routeId, () =>
    manageVariant(routeId, { kind: 'rename', variantId: b.id, name: 'Южный', confirmedVariantId }))
  assert.throws(() => rename(), /подтвердите/)
  assert.throws(() => rename(a.id), /подтвердите/)
  assert.deepEqual(getRouteDetails(routeId).variants, restored.variants)
  const renamed = rename(b.id)
  assert.equal(renamed.variants[1].status, 'draft')
  assert.equal(renamed.variants[1].name, 'Южный')
  assert.deepEqual(replayRouteEdit(routeId, 'undo', renamed.history.undo).variants, restored.variants)
}

export function testSurfaceTravelTime() {
  const routeId = createEmptyRoute({ name: 'Разные покрытия', year: 2027, doNotSnap: false })
  const a = createNode(routeId, 56, 60), b = createNode(routeId, 56, 61), c = createNode(routeId, 56, 62)
  const segment = (start: typeof a, end: typeof a, lengthM: number) => createSegment({
    routeId, startNodeId: start.id, endNodeId: end.id, lengthM,
    geometry: { type: 'LineString', coordinates: [[start.lng, start.lat], [end.lng, end.lat]] }
  })
  const unknown = segment(a, b, 1000), mixed = segment(b, c, 2000)
  const variant = createVariant({ routeId })
  setVariantSegments(variant.id, [unknown.id, mixed.id])
  createSurface({ segmentId: mixed.id, fromM: 0, toM: 800, surface: 'asphalt', source: 'osm' })
  createSurface({ segmentId: mixed.id, fromM: 900, toM: 1500, surface: 'ground', source: 'manual' })
  createSurface({ segmentId: mixed.id, fromM: 1500, toM: 1800, surface: 'trail', source: 'osm' })
  createSurface({ segmentId: mixed.id, fromM: 1800, toM: 1900, surface: 'unknown', source: 'osm' })
  const details = getRouteDetails(routeId)
  for (const speedUnknown of [2, 4]) {
    const speeds = speedsOf(updateSettings({ speedAsphalt: 8, speedGround: 3, speedTrail: 2, speedUnknown }))
    const stats = computeVariantStats(details, details.variants[0], 0, speeds)
    const [first, second] = stats.segments
    assert.equal(SURFACE_TITLE[first.mainSurface], 'Неизвестно')
    assert.deepEqual(first.meters, { asphalt: 0, ground: 0, trail: 0, unknown: 1000 })
    assert.deepEqual(second.meters, { asphalt: 800, ground: 600, trail: 300, unknown: 300 })
    assert.equal(second.mixedSurface, true)
    const mixedHours = 0.8 / 8 + 0.6 / 3 + 0.3 / 2 + 0.3 / speedUnknown
    assert.ok(Math.abs(second.hours - mixedHours) < 1e-10)
    assert.deepEqual(stats.nodes.map(n => n.distanceM), [0, 1000, 3000])
    assert.equal(stats.nodes[1].hours, 1 / speedUnknown)
    assert.ok(Math.abs(stats.nodes[2].hours - (1 / speedUnknown + mixedHours)) < 1e-10)
  }
}
