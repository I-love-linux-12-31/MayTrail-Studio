import assert from 'node:assert/strict'
import type { Position } from '../src/shared/model'
import { closeDatabase } from '../src/main/database'
import { createEmptyRoute, drawRouteLine } from '../src/main/routeDrawing'
import { getRouteDetails } from '../src/main/routeOverview'
import { openRouteEditor, recordRouteEdit, replayRouteEdit } from '../src/main/routeHistory'
import { editRouteSegment } from '../src/main/segmentEditing'
import { manageVariant } from '../src/main/routeManagement'
import { moveEditorNode } from '../src/main/routeTopology'
import { createNode, createSegment, createSurface, createVariant, setVariantSegments, updateVariant } from '../src/main/repository'

export function testForkAndCopy() {
  const routeId = createEmptyRoute({ name: 'Развилка', year: 2027, doNotSnap: true })
  const points: Position[] = [[60, 57], [60.01, 57.01], [60.02, 57]]
  const original = drawRouteLine({ routeId, points, existingVariantCount: 0 })
  const first = original.segments[0]
  const variant = original.variants[0]
  openRouteEditor(routeId)
  const split = editRouteSegment(routeId, {
    kind: 'split', point: points[1], index: 1, expected: points, segmentId: first.id, variantId: variant.id
  })
  const [head, tail] = split.segments
  const branch = { nodeId: head.endNodeId, index: 1, variantId: variant.id }
  const otherPoints = [points[1], [59.99, 57.02], [59.98, 57.01]]
  const fork = drawRouteLine({ routeId, points: otherPoints, existingVariantCount: 1, branch })
  assert.deepEqual(fork.variants.map(v => v.segmentIds), [[head.id, tail.id], [head.id, fork.segments[2].id]])
  assert.equal(fork.segments[2].startNodeId, branch.nodeId)
  assert.equal(fork.nodes.length, 4)
  assert.throws(() => drawRouteLine({ routeId, points: otherPoints, existingVariantCount: 2, branch: { ...branch, index: 2 } }))
  const moved = recordRouteEdit(routeId, () => moveEditorNode(routeId, { nodeId: branch.nodeId, from: points[1], to: [60.005, 57.01] }))
  assert.deepEqual(moved.segments[0].geometry.coordinates.at(-1), [60.005, 57.01])
  assert.deepEqual(moved.segments[2].geometry.coordinates.slice(0, 2), [[60.005, 57.01], otherPoints[1]])
  updateVariant(variant.id, { status: 'approved' })
  const copyId = createEmptyRoute({ name: 'Копия', year: 2028, doNotSnap: true, copyFrom: routeId })
  closeDatabase()
  const copy = openRouteEditor(copyId)
  assert.equal(copy.nodes.length, 4)
  assert.equal(copy.segments.length, 3)
  assert.equal(copy.variants[0].segmentIds[0], copy.variants[1].segmentIds[0])
  assert.ok(copy.variants.every(v => v.status === 'draft'))
  assert.ok(copy.segments.every(s => !moved.segments.some(original => original.id === s.id)))
  const modifiedCopy = recordRouteEdit(copyId, () => manageVariant(copyId, { kind: 'delete', variantId: copy.variants[0].id }))
  assert.equal(modifiedCopy.segments.length, 2)
  assert.equal(modifiedCopy.variants[0].segmentIds.length, 2)
  assert.deepEqual(getRouteDetails(routeId).segments, moved.segments)
}

export function testSplitSharedReversed() {
  const routeId = createEmptyRoute({ name: 'Встречный проход', year: 2027, doNotSnap: false })
  const points: Position[] = [[60, 57], [60.01, 57], [60.02, 57]]
  const original = drawRouteLine({ routeId, points, existingVariantCount: 0 })
  const common = original.segments[0]
  const other = createNode(routeId, 58, 61)
  const lead = createSegment({ routeId, startNodeId: other.id, endNodeId: common.endNodeId,
    geometry: { type: 'LineString', coordinates: [[61, 58], points[2]] } })
  const reverse = createVariant({ routeId })
  setVariantSegments(reverse.id, [lead.id, common.id])
  createSurface({ segmentId: common.id, fromM: 1, toM: common.lengthM - 1, surface: 'ground', source: 'manual' })
  const before = openRouteEditor(routeId)
  const split = editRouteSegment(routeId, {
    kind: 'split', index: 1, point: points[1], expected: points, segmentId: common.id, variantId: original.variants[0].id
  })
  const newId = split.variants[0].segmentIds[1]
  assert.deepEqual(split.variants[1].segmentIds, [lead.id, newId, common.id])
  const surfaces = split.segments.flatMap(s => s.surfaces)
  assert.equal(surfaces.length, 2)
  assert.ok(Math.abs(surfaces.reduce((sum,s) => sum + s.toM - s.fromM, 0) - (common.lengthM - 2)) < 0.01)
  const undone = replayRouteEdit(routeId, 'undo', split.history.undo)
  assert.deepEqual(undone.nodes, before.nodes)
  assert.deepEqual(undone.segments, before.segments)
  assert.deepEqual(undone.variants, before.variants)
  const redone = replayRouteEdit(routeId, 'redo', undone.history.redo)
  assert.deepEqual(redone.variants, split.variants)
  assert.deepEqual(redone.segments, split.segments)
}

export function testBranchFromLineAndApprovedMove() {
  const routeId = createEmptyRoute({ name: 'Узел внутри линии', year: 2027, doNotSnap: false })
  const points: Position[] = [[60, 57], [60.02, 57], [60.03, 57]]
  const original = drawRouteLine({ routeId, points, existingVariantCount: 0 })
  const [variant] = original.variants
  const segment = original.segments[0]
  const junction: Position = [60.01, 57]
  const line = {
    routeId, existingVariantCount: 1, points: [junction, [60.01, 57.01]],
    branch: { variantId: variant.id, segmentId: segment.id, expected: points, edgeIndex: 1 }
  }
  openRouteEditor(routeId)
  const fork = recordRouteEdit(routeId, () => drawRouteLine(line))
  assert.equal(fork.variants[0].segmentIds[0], fork.variants[1].segmentIds[0])
  assert.equal(fork.segments.length, 3)
  const undone = replayRouteEdit(routeId, 'undo', fork.history.undo)
  assert.deepEqual(undone.segments, original.segments)
  assert.deepEqual(undone.nodes, original.nodes)
  assert.deepEqual(undone.variants, original.variants)
  replayRouteEdit(routeId, 'redo', undone.history.redo)
  const nodeId = fork.segments.find(s => s.id === segment.id)!.endNodeId
  const move = { nodeId, from: junction, to: [60.012, 57.001] }
  updateVariant(variant.id, { status: 'approved' })
  const approved = openRouteEditor(routeId)
  const save = (confirmedVariantId?: number) => recordRouteEdit(routeId, () =>
    moveEditorNode(routeId, { ...move, confirmedVariantId }))
  assert.throws(() => save(), /подтвердите/)
  assert.throws(() => save(fork.variants[1].id), /подтвердите/)
  assert.deepEqual(getRouteDetails(routeId).nodes, approved.nodes)
  assert.equal(getRouteDetails(routeId).variants[0].status, 'approved')
  const moved = save(variant.id)
  assert.equal(moved.variants[0].status, 'draft')
  assert.equal(moved.nodes.find(n => n.id === nodeId)?.lng, move.to[0])
  const restored = replayRouteEdit(routeId, 'undo', moved.history.undo)
  assert.deepEqual(restored.nodes, approved.nodes)
  assert.deepEqual(restored.variants, approved.variants)
  updateVariant(fork.variants[1].id, { status: 'archived' })
  assert.throws(() => save(variant.id), /архивный/)
  assert.equal(getRouteDetails(routeId).variants[0].status, 'approved')
}
