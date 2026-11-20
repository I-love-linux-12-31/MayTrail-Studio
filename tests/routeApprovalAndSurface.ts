import assert from 'node:assert/strict'
import { createEmptyRoute, drawRouteLine } from '../src/main/routeDrawing'
import { openRouteEditor, recordRouteEdit, replayRouteEdit } from '../src/main/routeHistory'
import { manageVariant } from '../src/main/routeManagement'
import { getRouteDetails } from '../src/main/routeOverview'
import { editRouteSegment } from '../src/main/segmentEditing'
import { createNode, createSegment, createSurface, createVariant, setVariantSegments } from '../src/main/repository'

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
}
