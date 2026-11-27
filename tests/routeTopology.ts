import assert from 'node:assert/strict'
import type { Position } from '../src/shared/model'
import { variantLines, variantSteps } from '../src/shared/variantPath'
import { closeDatabase, openDatabase } from '../src/main/database'
import { createEmptyRoute, drawRouteLine } from '../src/main/routeDrawing'
import { getRouteDetails } from '../src/main/routeOverview'
import { openRouteEditor, recordRouteEdit, replayRouteEdit } from '../src/main/routeHistory'
import { editRouteSegment } from '../src/main/segmentEditing'
import { manageVariant } from '../src/main/routeManagement'
import { deleteEditorNode, previewNodeDeletion } from '../src/main/nodeDeletion'
import { moveEditorNode } from '../src/main/routeTopology'
import { createNode, createSegment, createSurface, createVariant, setVariantSegments, updateSegment, updateVariant } from '../src/main/repository'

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

export function testRejoinBranch() {
  const routeId = createEmptyRoute({ name: 'Схождение', year: 2027, doNotSnap: false })
  const a: Position = [60, 57], b: Position = [60.01, 57], c: Position = [60.02, 57]
  const original = drawRouteLine({ routeId, points: [a, b, c], existingVariantCount: 0 })
  const variantId = original.variants[0].id
  const fork = editRouteSegment(routeId, { kind: 'split', point: b, index: 1, expected: [a, b, c],
    segmentId: original.segments[0].id, variantId })
  const endNodeId = original.segments[0].endNodeId
  const request = { routeId, existingVariantCount: 1, branch: { variantId, index: 1, nodeId: fork.segments[0].endNodeId },
    endNodeId, points: [b, [60.015, 57.005], c] }
  openRouteEditor(routeId)
  assert.throws(() => drawRouteLine({ ...request, endNodeId: fork.segments[0].startNodeId }), /Конечный узел/)
  const joined = recordRouteEdit(routeId, () => drawRouteLine(request))
  assert.deepEqual(joined.nodes, fork.nodes)
  assert.equal(joined.segments.at(-1)!.endNodeId, endNodeId)
  const undone = replayRouteEdit(routeId, 'undo', joined.history.undo)
  assert.deepEqual(undone.segments, fork.segments)
  replayRouteEdit(routeId, 'redo', undone.history.redo)
  closeDatabase()
  const saved = openRouteEditor(routeId)
  assert.deepEqual(saved.segments, joined.segments)
  const to: Position = [60.021, 57]
  const moved = recordRouteEdit(routeId, () => moveEditorNode(routeId, { nodeId: endNodeId, from: c, to }))
  assert.deepEqual(moved.segments.slice(1).map(segment => segment.geometry.coordinates.at(-1)), [to, to])
}

export function testExtendFinish() {
  const routeId = createEmptyRoute({ name: 'Продолжение', year: 2027, doNotSnap: false })
  const points: Position[] = [[60, 56], [60.001, 56]]
  const original = drawRouteLine({ routeId, points, existingVariantCount: 0 })
  const variant = original.variants[0], segment = original.segments[0]
  manageVariant(routeId, { kind: 'duplicate', variantId: variant.id })
  const before = openRouteEditor(routeId)
  const branch = { extend: true, variantId: variant.id, nodeId: segment.endNodeId, index: 1 }
  const request = { routeId, existingVariantCount: 2, branch, points: [points[1], [60.002, 56]] }
  const after = recordRouteEdit(routeId, () => drawRouteLine(request))
  assert.deepEqual(after.variants.map(v => v.id), before.variants.map(v => v.id))
  assert.deepEqual(after.variants[0].segmentIds, [segment.id, after.segments.at(-1)!.id])
  assert.deepEqual(after.variants[1], before.variants[1])
  assert.equal(after.segments.at(-1)?.startNodeId, branch.nodeId)
  assert.throws(() => drawRouteLine(request), /Финиш варианта изменился/)
  assert.deepEqual(replayRouteEdit(routeId, 'undo', after.history.undo).variants, before.variants)
  updateVariant(variant.id, { status: 'approved' })
  assert.throws(() => drawRouteLine(request), /подтвердите/)
  const extended = recordRouteEdit(routeId, () => drawRouteLine({ ...request, confirmedVariantId: variant.id }))
  assert.equal(extended.variants[0].status, 'draft')
  replayRouteEdit(routeId, 'undo', extended.history.undo)
  updateVariant(variant.id, { status: 'archived' })
  assert.throws(() => drawRouteLine({ ...request, confirmedVariantId: variant.id }), /архивный/)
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

export function testDirectEdits() {
  const routeId = createEmptyRoute({ name: 'Прямая правка', year: 2027, doNotSnap: false })
  const points: Position[] = [[60, 56], [60.004, 56.002], [60.008, 56], [60.011, 56], [60.016, 56]]
  const root = drawRouteLine({ routeId, points, existingVariantCount: 0 })
  const variantId = root.variants[0].id
  openRouteEditor(routeId)
  const split = editRouteSegment(routeId, { kind: 'split', variantId, segmentId: root.segments[0].id,
    index: 2, point: points[2], expected: points })
  const [head] = split.segments
  const nodeId = head.endNodeId
  const branch = { nodeId, variantId, index: 1 }
  const long = [points[2], [60.009, 56.004], [60.01, 56.008]]
  drawRouteLine({ routeId, branch, points: long, existingVariantCount: 1 })
  drawRouteLine({ routeId, branch, points: [points[2], [60.005, 56.008]], existingVariantCount: 2 })
  const all = drawRouteLine({ routeId, points: [[60.1, 56.1], [60.2, 56.2]], existingVariantCount: 3 })
  for (const s of all.segments) {
    updateSegment(s.id, { state: 'snapped', osmWayId: String(s.id) })
    createSurface({ segmentId: s.id, source: 'osm', surface: 'trail', fromM: 0, toM: s.lengthM / 2 })
    createSurface({ segmentId: s.id, source: 'manual', surface: 'ground', fromM: s.lengthM / 2, toM: s.lengthM })
  }
  const before = openRouteEditor(routeId)
  const geometry = (data: typeof before) => [data.nodes, data.segments, data.variants]
  const move = () => recordRouteEdit(routeId, () => moveEditorNode(routeId, { nodeId, from: points[2], to: [60.01, 56.01] }))
  const moved = move()
  for (const segment of moved.segments) {
    if (segment.startNodeId !== nodeId && segment.endNodeId !== nodeId) {
      assert.deepEqual(segment, before.segments.find(s => s.id === segment.id))
      continue
    }
    const endpoint = segment.startNodeId === nodeId ? 0 : -1
    assert.deepEqual(segment.geometry.coordinates.at(endpoint), [60.01, 56.01])
    assert.equal(segment.state, 'snap_outdated')
    assert.equal(segment.osmWayId, null)
    assert.deepEqual(segment.surfaces.map(f => f.source), ['manual'])
  }
  assert.deepEqual(geometry(replayRouteEdit(routeId, 'undo', moved.history.undo)), geometry(before))
  const shift = () => editRouteSegment(routeId, { kind: 'shift', variantId, segmentId: head.id,
    expected: head.geometry.coordinates, offset: [0.001, 0.002] })
  const shifted = shift()
  assert.deepEqual(shifted.nodes, before.nodes)
  assert.deepEqual(shifted.segments[0].geometry.coordinates, [points[0], [points[1][0] + 0.001, points[1][1] + 0.002], points[2]])
  assert.equal(shifted.segments[0].state, 'snap_outdated')
  assert.deepEqual(shifted.segments.slice(1), before.segments.slice(1))
  assert.deepEqual(geometry(replayRouteEdit(routeId, 'undo', shifted.history.undo)), geometry(before))
  const request = { nodeId, variantId, from: points[2] }
  const preview = () => previewNodeDeletion(routeId, request)
  const remove = (version?: string) => recordRouteEdit(routeId, () => deleteEditorNode(routeId, { ...request, version }))
  updateVariant(before.variants[2].id, { status: 'archived' })
  assert.throws(preview, /архивный/)
  assert.throws(remove, /архивный/)
  assert.deepEqual(getRouteDetails(routeId).segments, before.segments)
  updateVariant(before.variants[2].id, { status: 'draft' })
  const preDelete = openRouteEditor(routeId)
  const plan = preview()
  assert.deepEqual(plan.before, preDelete.segments.filter(s => s.startNodeId === nodeId || s.endNodeId === nodeId).map(s => s.geometry))
  assert.deepEqual(getRouteDetails(routeId).segments, preDelete.segments)
  assert.throws(() => remove('stale'), /предпросмотр/)
  assert.deepEqual(getRouteDetails(routeId).variants, preDelete.variants)
  const cut = remove(plan.version)
  assert.equal(cut.nodes.some(n => n.id === nodeId), false)
  assert.deepEqual(cut.variants.map(v => v.id), [variantId, before.variants[1].id, before.variants[3].id])
  const main = cut.segments.find(s => s.id === cut.variants[0].segmentIds[0])!
  const side = cut.segments.find(s => s.id === cut.variants[1].segmentIds[0])!
  assert.deepEqual(plan.after, [side.geometry, main.geometry])
  assert.deepEqual(main.geometry.coordinates, points.filter((_, i) => i !== 2))
  assert.deepEqual(side.geometry.coordinates, long.slice(1))
  assert.notEqual(side.startNodeId, main.startNodeId)
  assert.deepEqual(cut.segments.find(s => s.id === before.segments[4].id), before.segments[4])
  for (const s of [side, main]) {
    assert.equal(s.state, 'snap_outdated')
    assert.equal(s.osmWayId, null)
    assert.equal(s.surfaces.some(f => f.source === 'osm'), false)
    assert.deepEqual(s.geometry.coordinates[0], cut.nodes.filter(n => n.id === s.startNodeId).map(n => [n.lng,n.lat])[0])
    assert.deepEqual(s.geometry.coordinates.at(-1), cut.nodes.filter(n => n.id === s.endNodeId).map(n => [n.lng,n.lat])[0])
  }
  const undone = replayRouteEdit(routeId, 'undo', cut.history.undo)
  assert.deepEqual(geometry(undone), geometry(preDelete))
  assert.deepEqual(geometry(replayRouteEdit(routeId, 'redo', undone.history.redo)), geometry(cut))
  closeDatabase()
  assert.deepEqual(getRouteDetails(routeId).variants, cut.variants)
}

export function testDeleteFormerFinish() {
  const routeId = createEmptyRoute({ name: 'Ответвление от финиша', year: 2027, doNotSnap: false })
  const main: Position[] = [[60, 56], [60.01, 56], [60.02, 56]]
  const { segments: [segment], variants: [original] } = drawRouteLine({ routeId, points: main, existingVariantCount: 0 })
  const extension = [main[2], [60.03, 56], [60.04, 56]]
  const branched = drawRouteLine({ routeId, points: extension, existingVariantCount: 1,
    branch: { variantId: original.id, nodeId: segment.endNodeId, index: 1 } })
  const branch = branched.variants[1].id
  openRouteEditor(routeId)
  const cut = recordRouteEdit(routeId, () => deleteEditorNode(routeId, {
    nodeId: segment.endNodeId, from: main[2], variantId: branch
  }))
  assert.deepEqual(cut.variants.map(v => v.segmentIds), [[segment.id], [branched.segments[1].id]])
  assert.deepEqual(cut.segments.map(s => s.geometry.coordinates), [main.slice(0, -1), extension.slice(1)])
  assert.notEqual(cut.segments[0].endNodeId, cut.segments[1].startNodeId)
  const last = cut.segments[1]
  const erased = recordRouteEdit(routeId, () => deleteEditorNode(routeId, {
    nodeId: last.endNodeId, from: extension[2], variantId: branch
  }))
  assert.deepEqual(erased.variants.map(v => v.id), [original.id])
  assert.equal(erased.nodes.length, 2)
  assert.deepEqual(replayRouteEdit(routeId, 'undo', erased.history.undo).segments, cut.segments)
}

export function testCutAndReconnect() {
  const routeId = createEmptyRoute({ name: 'Два конца разрыва', year: 2027, doNotSnap: false })
  const nodes = [0, 1, 2, 3].map(i => createNode(routeId, 56, 60 + i * 0.001))
  const edges = nodes.slice(1).map((end, i) => createSegment({
    routeId, startNodeId: nodes[i].id, endNodeId: end.id, lengthM: 60,
    geometry: { type: 'LineString', coordinates: [[nodes[i].lng, 56], [end.lng, 56]] }
  }))
  const original = createVariant({ routeId, name: 'Исходный трек' })
  const sibling = createVariant({ routeId })
  const all = edges.map(edge => edge.id)
  for (const id of [original.id, sibling.id]) setVariantSegments(id, all)
  createSurface({ segmentId: edges[2].id, surface: 'trail', source: 'manual', fromM: 0, toM: 60 })
  openRouteEditor(routeId)
  const middle = edges[1]
  const cut = editRouteSegment(routeId, { kind: 'deleteSegment', variantId: original.id,
    segmentId: middle.id, expected: middle.geometry.coordinates })
  const right = cut.variants[2]
  assert.deepEqual(cut.variants.map(v => v.segmentIds), [[all[0]], all, [all[2]]])
  const restored = replayRouteEdit(routeId, 'undo', cut.history.undo)
  assert.deepEqual(restored.variants.map(v => v.segmentIds), [all, all])
  replayRouteEdit(routeId, 'redo', restored.history.redo)
  closeDatabase()
  assert.deepEqual(openRouteEditor(routeId).variants, cut.variants)
  for (const reverse of [false, true]) {
    const [from, to] = reverse ? [nodes[2], nodes[1]] : [nodes[1], nodes[2]]
    const request = { routeId, existingVariantCount: 3, points: [[from.lng, from.lat], [to.lng, to.lat]],
      branch: { variantId: reverse ? right.id : original.id, index: reverse ? 0 : 1, nodeId: from.id, extend: true },
      endNodeId: to.id, endVariantId: reverse ? original.id : right.id }
    const merged = recordRouteEdit(routeId, () => drawRouteLine(request))
    assert.deepEqual(merged.variants.map(v => v.id), [original.id, sibling.id])
    assert.equal(merged.variants[0].name, original.name)
    assert.deepEqual(merged.variants[1], cut.variants[1])
    assert.deepEqual(merged.nodes, cut.nodes)
    assert.deepEqual(merged.segments.slice(0, edges.length), cut.segments)
    const path = variantSteps(merged.variants[0].segmentIds.map(id => merged.segments.find(s => s.id === id)!))
    assert.deepEqual(path.map(s => s.start), nodes.slice(0, 3).map(n => n.id))
    assert.equal(path.at(-1)!.end, nodes[3].id)
    assert.deepEqual(path.map(s => s.beginsPart), [true, false, false])
    const undone = replayRouteEdit(routeId, 'undo', merged.history.undo)
    assert.deepEqual(undone.variants, cut.variants)
    const redone = replayRouteEdit(routeId, 'redo', undone.history.redo)
    assert.deepEqual(redone.variants, merged.variants)
    replayRouteEdit(routeId, 'undo', redone.history.undo)
  }

  // Старый редактор оставлял пропуск в номерах позиций. Импортированные части GPX его не имеют.
  setVariantSegments(original.id, all)
  setVariantSegments(right.id, [all[0], all[2]])
  openDatabase().prepare('DELETE FROM variant_segment WHERE variant_id = ? AND segment_id = ?').run(original.id, middle.id)
  const repaired = openRouteEditor(routeId)
  assert.deepEqual(repaired.variants.map(v => v.segmentIds), [[all[0]], all, [all[0], all[2]], [all[2]]])
  assert.deepEqual(openRouteEditor(routeId).variants, repaired.variants)
  const filled = drawRouteLine({ routeId, existingVariantCount: repaired.variants.length,
    branch: { variantId: right.id, nodeId: nodes[2].id, index: 1 }, endVariantId: right.id, endNodeId: nodes[1].id,
    points: [[nodes[2].lng, 56], [nodes[1].lng, 56]] })
  assert.equal(filled.variants.length, repaired.variants.length)
  assert.deepEqual(filled.variants.find(v => v.id === right.id)!.segmentIds, [all[0], filled.segments.at(-1)!.id, all[2]])
}

export function testReversedPartAfterCut() {
  const routeId = createEmptyRoute({ name: 'Продление со старта', year: 2027, doNotSnap: false })
  const [a, b, c, d]: Position[] = [0, 1, 2, 3].map(i => [60 + i / 1000, 56])
  let route = drawRouteLine({ routeId, existingVariantCount: 0, points: [c, d] })
  const variantId = route.variants[0].id
  for (const points of [[c, b], [b, a]]) {
    const node = route.nodes.find(n => n.lng === points[0][0])!
    route = drawRouteLine({ routeId, existingVariantCount: 1, points,
      branch: { variantId, nodeId: node.id, index: 0, extend: true } })
  }
  const middle = route.segments.find(s => s.id === route.variants[0].segmentIds[1])!
  // У старой базы есть порядок участков, но отсутствует информация об обходе.
  openDatabase().prepare('UPDATE variant_segment SET reversed = 0 WHERE variant_id = ?').run(variantId)
  openRouteEditor(routeId)
  const lines = (route: ReturnType<typeof getRouteDetails>) => route.variants.flatMap(v =>
    variantLines(v.segmentIds.map(id => route.segments.find(s => s.id === id)!), v.reversedSegmentIds).map(l => l.coordinates))
  const cut = editRouteSegment(routeId, { kind: 'deleteSegment', variantId, segmentId: middle.id, expected: middle.geometry.coordinates })
  assert.deepEqual(lines(cut), [[a, b], [c, d]])
  const undo = replayRouteEdit(routeId, 'undo', cut.history.undo)
  assert.deepEqual(lines(undo), [[a, b, c, d]])
  replayRouteEdit(routeId, 'redo', undo.history.redo)
  closeDatabase()
  assert.deepEqual(lines(openRouteEditor(routeId)), [[a, b], [c, d]])
  const joined = drawRouteLine({ routeId, existingVariantCount: 2, points: [b, c],
    branch: { variantId, nodeId: middle.endNodeId, index: 1, extend: true },
    endNodeId: middle.startNodeId, endVariantId: cut.variants[1].id })
  assert.deepEqual(lines(joined), [[a, b, c, d]])
}
