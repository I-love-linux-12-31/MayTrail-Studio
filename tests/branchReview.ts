// Дополнительные сценарии для функций ветки feature/route-editor:
// направление обхода одиночных частей, предпросмотр удаления общего узла,
// перевод утверждённых вариантов в черновик и пересчёт покрытия.
import assert from 'node:assert/strict'
import type { Position } from '../src/shared/model'
import type { RouteDetails } from '../src/shared/ipc'
import { variantLines } from '../src/shared/variantPath'
import { closeDatabase } from '../src/main/database'
import { createEmptyRoute, drawRouteLine } from '../src/main/routeDrawing'
import { getRouteDetails } from '../src/main/routeOverview'
import { openRouteEditor, recordRouteEdit, replayRouteEdit } from '../src/main/routeHistory'
import { editRouteSegment } from '../src/main/segmentEditing'
import { manageVariant } from '../src/main/routeManagement'
import { deleteEditorNode, previewNodeDeletion } from '../src/main/nodeDeletion'
import { moveEditorNode } from '../src/main/routeTopology'
import { createSurface, createVariant, replaceOsmWays, setVariantSegments, updateSegment, updateVariant } from '../src/main/repository'
import { findSnap } from '../src/main/osm/snapping'

const lines = (route: RouteDetails) => route.variants.map(v =>
  variantLines(v.segmentIds.map(id => route.segments.find(s => s.id === id)!), v.reversedSegmentIds).map(l => l.coordinates))

const a: Position = [60.000, 56.5], b: Position = [60.001, 56.5], x: Position = [60.0015, 56.5005]
const c: Position = [60.002, 56.5], d: Position = [60.003, 56.5]
const defaultPoints = [b, x, c, d]

/** Вариант из одного участка, который хранится как c→x→b, а обходится b→x→c. */
function reversedSingle(name: string, [b, x, c, d]: Position[] = defaultPoints) {
  const routeId = createEmptyRoute({ name, year: 2027, doNotSnap: false })
  let route = drawRouteLine({ routeId, existingVariantCount: 0, points: [c, d] })
  const variantId = route.variants[0].id
  const [original] = route.segments
  route = drawRouteLine({ routeId, existingVariantCount: 1, points: [c, x, b],
    branch: { variantId, nodeId: original.startNodeId, index: 0, extend: true } })
  assert.deepEqual(lines(route), [[[b, x, c, d]]])
  openRouteEditor(routeId)
  const cut = editRouteSegment(routeId, { kind: 'deleteSegment', variantId, segmentId: original.id,
    expected: original.geometry.coordinates })
  assert.deepEqual(lines(cut), [[[b, x, c]]], 'одиночная часть сохраняет направление после разрыва')
  const [single] = cut.segments
  assert.deepEqual(single.geometry.coordinates, [c, x, b], 'геометрия хранится в направлении рисования')
  return { routeId, variantId, single, cut }
}

export function testReversedSingleSurvivesOperations() {
  const { routeId, variantId, single, cut } = reversedSingle('Одиночная часть')

  // История и повторное открытие базы.
  const undone = replayRouteEdit(routeId, 'undo', cut.history.undo)
  assert.deepEqual(lines(undone), [[[b, x, c, d]]])
  replayRouteEdit(routeId, 'redo', undone.history.redo)
  closeDatabase()
  assert.deepEqual(lines(openRouteEditor(routeId)), [[[b, x, c]]], 'направление сохранено в базе')

  // Копия варианта и копия маршрута.
  const duplicated = recordRouteEdit(routeId, () => manageVariant(routeId, { kind: 'duplicate', variantId }))
  assert.deepEqual(lines(duplicated), [[[b, x, c]], [[b, x, c]]], 'копия варианта')
  const copyId = createEmptyRoute({ name: 'Копия одиночной части', year: 2028, doNotSnap: false, copyFrom: routeId })
  assert.deepEqual(lines(getRouteDetails(copyId)), [[[b, x, c]], [[b, x, c]]], 'копия маршрута')
  openRouteEditor(routeId)
  const copyVariant = duplicated.variants[1].id
  recordRouteEdit(routeId, () => manageVariant(routeId, { kind: 'delete', variantId: copyVariant }))

  // Ручное покрытие отсчитывается от начала обхода (b), а хранится от начала геометрии (c).
  const length = single.lengthM!
  const surfaced = editRouteSegment(routeId, { kind: 'surface', segmentId: single.id, variantId, expected: single.geometry.coordinates,
    expectedSurfaceIds: [], surface: 'trail', range: [0, 10] })
  const manual = surfaced.segments[0].surfaces.find(s => s.source === 'manual')!
  assert.ok(Math.abs(manual.fromM - (length - 10)) < 1e-6 && Math.abs(manual.toM - length) < 1e-6,
    `интервал [0, 10] от b должен лечь в конец геометрии: ${manual.fromM}..${manual.toM} из ${length}`)

  // Разделение одиночной обратной части сохраняет порядок обхода.
  const split = editRouteSegment(routeId, { kind: 'split', segmentId: single.id, variantId, index: 1, point: x,
    expected: single.geometry.coordinates })
  assert.deepEqual(lines(split), [[[b, x, c]]], 'после разделения')
  assert.equal(split.variants[0].segmentIds.length, 2)
  closeDatabase()
  assert.deepEqual(lines(openRouteEditor(routeId)), [[[b, x, c]]], 'после разделения и открытия базы')
}

export function testOppositeVariantsNodeDeletion() {
  const routeId = createEmptyRoute({ name: 'Встречные варианты', year: 2027, doNotSnap: false })
  const route = drawRouteLine({ routeId, existingVariantCount: 0, points: [a, b, c] })
  const forward = route.variants[0]
  const split = (() => {
    openRouteEditor(routeId)
    return editRouteSegment(routeId, { kind: 'split', segmentId: route.segments[0].id, variantId: forward.id,
      index: 1, point: b, expected: [a, b, c] })
  })()
  const [left, right] = split.segments
  const backward = createVariant({ routeId, name: 'Обратно' })
  setVariantSegments(backward.id, [right.id, left.id], [right.id, left.id])
  openRouteEditor(routeId)
  assert.deepEqual(lines(getRouteDetails(routeId)), [[[a, b, c]], [[c, b, a]]])
  const middle = left.endNodeId
  const request = { nodeId: middle, from: b, variantId: forward.id }
  const preview = previewNodeDeletion(routeId, request)
  assert.equal(preview.before.length, 2)
  assert.deepEqual(preview.after.map(l => l.coordinates), [[a, c]], 'предпросмотр соединяет участки')
  const joined = recordRouteEdit(routeId, () => deleteEditorNode(routeId, { ...request, version: preview.version }))
  assert.equal(joined.segments.length, 1)
  assert.deepEqual(lines(joined), [[[a, c]], [[c, a]]], 'встречный вариант сохраняет обратный обход')
  const undone = replayRouteEdit(routeId, 'undo', joined.history.undo)
  assert.deepEqual(lines(undone), [[[a, b, c]], [[c, b, a]]])
  replayRouteEdit(routeId, 'redo', undone.history.redo)
  closeDatabase()
  assert.deepEqual(lines(openRouteEditor(routeId)), [[[a, c]], [[c, a]]])
}

export function testNodeDeletionVersionAndApproval() {
  const routeId = createEmptyRoute({ name: 'Предпросмотр удаления', year: 2027, doNotSnap: false })
  const y: Position = [60.0025, 56.5003]
  const route = drawRouteLine({ routeId, existingVariantCount: 0, points: [a, b, c, y, d] })
  const variant = route.variants[0]
  openRouteEditor(routeId)
  const split = editRouteSegment(routeId, { kind: 'split', segmentId: route.segments[0].id, variantId: variant.id,
    index: 2, point: c, expected: [a, b, c, y, d] })
  const [head, tail] = split.segments
  const surfaced = editRouteSegment(routeId, { kind: 'surface', segmentId: tail.id, variantId: variant.id,
    expected: tail.geometry.coordinates, expectedSurfaceIds: [], surface: 'asphalt' })
  const tailLength = surfaced.segments[1].lengthM!
  const request = { nodeId: head.endNodeId, from: c, variantId: variant.id }
  const stale = previewNodeDeletion(routeId, request)

  // Изменение соседнего участка после открытия предпросмотра.
  const moved = editRouteSegment(routeId, { kind: 'move', segmentId: head.id, variantId: variant.id, index: 1,
    point: [60.001, 56.501], expected: head.geometry.coordinates })
  assert.throws(() => recordRouteEdit(routeId, () => deleteEditorNode(routeId, { ...request, version: stale.version })),
    /предпросмотр/, 'устаревший предпросмотр отклоняется')
  const fresh = previewNodeDeletion(routeId, request)
  assert.notEqual(fresh.version, stale.version)

  // Утверждённый вариант требует подтверждения и после него становится черновиком.
  recordRouteEdit(routeId, () => manageVariant(routeId, { kind: 'approve', variantId: variant.id, previousId: null }))
  assert.throws(() => recordRouteEdit(routeId, () => deleteEditorNode(routeId, { ...request, version: fresh.version,
    confirmedVariantId: variant.id })), /предпросмотр/, 'смена статуса тоже требует нового предпросмотра')
  const approvedPreview = previewNodeDeletion(routeId, request)
  assert.throws(() => recordRouteEdit(routeId, () => deleteEditorNode(routeId, { ...request, version: approvedPreview.version })),
    /подтвердите/)
  const deleted = recordRouteEdit(routeId, () => deleteEditorNode(routeId, { ...request, version: approvedPreview.version,
    confirmedVariantId: variant.id }))
  assert.equal(deleted.variants[0].status, 'draft')
  assert.equal(deleted.segments.length, 1)
  const [joined] = deleted.segments
  assert.deepEqual(joined.geometry.coordinates, [a, [60.001, 56.501], y, d])
  const manual = joined.surfaces.filter(s => s.source === 'manual')
  assert.equal(manual.length, 1, 'ручное покрытие хвоста переносится в объединённый участок')
  assert.ok(Math.abs(manual[0].toM - joined.lengthM!) < 1e-6)
  assert.ok(manual[0].fromM > 0 && manual[0].toM - manual[0].fromM < tailLength, 'отрезок у удалённого узла не покрыт')
  const restored = replayRouteEdit(routeId, 'undo', deleted.history.undo)
  assert.equal(restored.variants[0].status, 'approved')
  assert.deepEqual(restored.segments, getRouteDetails(routeId).segments)
  assert.deepEqual(restored.segments.map(s => s.geometry.coordinates), moved.segments.map(s => s.geometry.coordinates))
}

export function testSurfaceFollowsLengthAndDoNotSnap() {
  const routeId = createEmptyRoute({ name: 'Покрытие после правки', year: 2027, doNotSnap: false })
  const route = drawRouteLine({ routeId, existingVariantCount: 0, points: [a, c, d] })
  const variant = route.variants[0]
  const [segment] = route.segments
  const length = segment.lengthM!
  updateSegment(segment.id, { state: 'snapped', osmWayId: 'way/1' })
  const osm = createSurface({ segmentId: segment.id, fromM: 0, toM: length / 2, surface: 'ground', source: 'osm' })
  const manual = createSurface({ segmentId: segment.id, fromM: length / 2, toM: length, surface: 'trail', source: 'manual' })
  openRouteEditor(routeId)

  // Сдвиг промежуточной точки: привязка устарела, интервалы растягиваются пропорционально.
  const bent = editRouteSegment(routeId, { kind: 'move', segmentId: segment.id, variantId: variant.id, index: 1,
    point: [60.002, 56.502], expected: segment.geometry.coordinates })
  const edited = bent.segments[0]
  assert.equal(edited.state, 'snap_outdated')
  assert.ok(edited.lengthM! > length)
  const byId = new Map(edited.surfaces.map(s => [s.id, s]))
  assert.ok(Math.abs(byId.get(osm.id)!.toM - edited.lengthM! / 2) < 1e-6, 'OSM-интервал сохраняет долю длины')
  assert.ok(Math.abs(byId.get(manual.id)!.fromM - edited.lengthM! / 2) < 1e-6)
  assert.ok(Math.abs(byId.get(manual.id)!.toM - edited.lengthM!) < 1e-6, 'ручной интервал доходит до конца')

  // «Не привязывать» снимает устаревшую привязку и покрытие OSM, оставляя ручное.
  const skipped = editRouteSegment(routeId, { kind: 'doNotSnap', value: true, segmentId: segment.id, variantId: variant.id,
    expected: edited.geometry.coordinates })
  const result = skipped.segments[0]
  assert.equal(result.state, 'not_snapped')
  assert.equal(result.osmWayId, null)
  assert.deepEqual(result.surfaces.map(s => s.source), ['manual'])

  // Перенос конечного узла: ручной интервал следует за длиной.
  const from = result.geometry.coordinates.at(-1)!
  const movedNode = recordRouteEdit(routeId, () => moveEditorNode(routeId, { nodeId: result.endNodeId, from, to: [60.004, 56.5] }))
  const after = movedNode.segments[0]
  assert.ok(Math.abs(after.surfaces[0].toM - after.lengthM!) < 1e-6)
  assert.ok(after.surfaces[0].fromM < after.surfaces[0].toM)
}

export function testApprovedVariantMoveNeedsConfirmation() {
  const routeId = createEmptyRoute({ name: 'Сдвиг утверждённого', year: 2027, doNotSnap: false })
  const route = drawRouteLine({ routeId, existingVariantCount: 0, points: [a, c] })
  const variant = route.variants[0]
  const [segment] = route.segments
  updateVariant(variant.id, { status: 'approved' })
  openRouteEditor(routeId)
  const request = { nodeId: segment.endNodeId, from: c, to: d }
  assert.throws(() => recordRouteEdit(routeId, () => moveEditorNode(routeId, request)), /подтвердите/)
  assert.equal(getRouteDetails(routeId).variants[0].status, 'approved')
  const moved = recordRouteEdit(routeId, () => moveEditorNode(routeId, { ...request, confirmedVariantId: variant.id }))
  assert.equal(moved.variants[0].status, 'draft')
  const shifted = editRouteSegment(routeId, { kind: 'shift', segmentId: segment.id, variantId: variant.id, offset: [0, 0.001],
    expected: moved.segments[0].geometry.coordinates })
  assert.deepEqual(shifted.segments[0].geometry.coordinates, [[a[0], a[1] + 0.001], [d[0], d[1] + 0.001]])
  const undo1 = replayRouteEdit(routeId, 'undo', shifted.history.undo)
  const undo2 = replayRouteEdit(routeId, 'undo', undo1.history.undo)
  assert.equal(undo2.variants[0].status, 'approved')
  assert.deepEqual(undo2.segments[0].geometry.coordinates, [a, c])
}

/** Прямая дорога сохраняет границу ручных покрытий и после удаления узла на ней. */
export function testJoinedStraightSurface() {
  const routeId = createEmptyRoute({ name: 'Двухточечный хвост', year: 2027, doNotSnap: false })
  const route = drawRouteLine({ routeId, existingVariantCount: 0, points: [a, b, c] })
  const variant = route.variants[0]
  openRouteEditor(routeId)
  const split = editRouteSegment(routeId, { kind: 'split', segmentId: route.segments[0].id, variantId: variant.id,
    index: 1, point: b, expected: [a, b, c] })
  const [head, tail] = split.segments
  for (const s of [head, tail]) editRouteSegment(routeId, { kind: 'surface', segmentId: s.id, variantId: variant.id,
    expected: s.geometry.coordinates, expectedSurfaceIds: [], surface: s === head ? 'asphalt' : 'trail' })
  const remove = (point: Position) => recordRouteEdit(routeId, () =>
    deleteEditorNode(routeId, { nodeId: head.endNodeId, from: point, variantId: variant.id }))
  for (const reverse of [false, true]) {
    if (reverse) {
      setVariantSegments(variant.id, [tail.id, head.id], [tail.id, head.id])
      openRouteEditor(routeId)
    }
    const deleted = remove(b)
    const [joined] = deleted.segments
    assert.deepEqual(joined.geometry.coordinates, reverse ? [c, a] : [a, c])
    assert.deepEqual(joined.surfaces.map(f => f.surface), reverse ? ['trail', 'asphalt'] : ['asphalt', 'trail'])
    const [first, second] = joined.surfaces
    assert.equal(first.fromM, 0)
    assert.ok(Math.abs(first.toM - (reverse ? tail.lengthM : head.lengthM)) < 0.001)
    assert.equal(first.toM, second.fromM)
    assert.ok(Math.abs(second.toM - joined.lengthM) < 0.001)
    const restored = replayRouteEdit(routeId, 'undo', deleted.history.undo)
    assert.deepEqual(restored.segments.map(s => s.surfaces[0].surface), ['asphalt', 'trail'])
  }

  // При удалении вершины поворота короткая новая линия срезает обе прежние дороги.
  recordRouteEdit(routeId, () => moveEditorNode(routeId, { nodeId: head.endNodeId, from: b, to: x }))
  assert.deepEqual(remove(x).segments[0].surfaces, [])
}

function trail(id: string, ...points: Position[]) {
  return { osmId: id, tags: { highway: 'path', name: 'Тропа' }, surface: 'trail' as const, geometry: { type: 'LineString' as const, coordinates: points } }
}

export function testRingForwardLapFromMidEdge() {
  const p: Position = [60.7, 56.82], q: Position = [60.703, 56.82]
  const r: Position = [q[0], 56.822], s: Position = [p[0], r[1]]
  const middle: Position = [(p[0] + q[0]) / 2, p[1]]
  for (const ways of [[trail('191', p, q, r, s, p)], [trail('192', p, q, r), trail('193', r, s, p)]]) {
    replaceOsmWays(ways)
    for (const points of [[middle, q, r, s, p, middle], [s, p, middle], [r, s, p, q]]) {
      const routeId = createEmptyRoute({ name: 'Кольцо вперёд', year: 2027, doNotSnap: false })
      const draft = drawRouteLine({ routeId, points, existingVariantCount: 0 })
      const segment = draft.segments[0]
      openRouteEditor(routeId)
      const candidate = findSnap(segment.id).find(choice => !choice.partial)
      assert.ok(candidate, `нет полного совпадения для ${JSON.stringify(points)} (${ways.length} тропы)`)
      assert.deepEqual(candidate.points, points)
      const saved = editRouteSegment(routeId, { kind: 'applySnap', candidate, segmentId: segment.id,
        variantId: draft.variants[0].id, expected: points })
      assert.equal(saved.segments[0].state, 'snapped')
      assert.ok(Math.abs(saved.segments[0].surfaces.reduce((m, f) => m + f.toM - f.fromM, 0) - segment.lengthM!) < 0.01)
    }
  }
}

export function testPartialSnapOnReversedSingle() {
  const [b, x, c, d]: Position[] = [[60.01, 56.5], [60.015, 56.505], [60.02, 56.5], [60.03, 56.5]]
  const { routeId, variantId, single } = reversedSingle('Частичная привязка обратной части', [b, x, c, d])
  // Тропа покрывает только часть x→c (в направлении обхода b→x→c — вторую половину).
  replaceOsmWays([trail('201', x, c)])
  const candidate = findSnap(single.id)[0]
  assert.ok(candidate, 'магнит находит тропу')
  const saved = editRouteSegment(routeId, { kind: 'applySnap', candidate, segmentId: single.id, variantId,
    expected: single.geometry.coordinates })
  const [line] = lines(saved)[0]
  assert.deepEqual(line[0], b, 'старт обхода остаётся в b')
  assert.deepEqual(line.at(-1), c, 'финиш обхода остаётся в c')
  assert.equal(lines(saved)[0].length, 1, 'вариант остаётся одной линией')
  const snapped = saved.segments.filter(s => s.state === 'snapped')
  assert.equal(snapped.length, 1)
  assert.ok(saved.snapResult && saved.snapResult.snappedM < saved.snapResult.totalM)
  const undone = replayRouteEdit(routeId, 'undo', saved.history.undo)
  assert.deepEqual(lines(undone), [[[b, x, c]]])
}


/** snapResult.totalM должен совпадать с итоговой длиной частей исходного участка. */
export function testPartialSnapTotalLength() {
  const p: Position = [60.0, 56.5], q: Position = [60.01, 56.5]
  // Тропа идёт параллельно средней части участка в ~15 м к северу.
  const t1: Position = [60.004, 56.50013], t2: Position = [60.006, 56.50013]
  replaceOsmWays([trail('401', t1, t2)])
  const routeId = createEmptyRoute({ name: 'Длина после частичной привязки', year: 2027, doNotSnap: false })
  const draft = drawRouteLine({ routeId, existingVariantCount: 0, points: [p, q] })
  const [segment] = draft.segments
  openRouteEditor(routeId)
  const candidate = findSnap(segment.id)[0]
  assert.ok(candidate?.partial, 'частичное совпадение')
  const saved = editRouteSegment(routeId, { kind: 'applySnap', candidate, segmentId: segment.id,
    variantId: draft.variants[0].id, expected: [p, q] })
  const actual = saved.segments.reduce((m, s) => m + s.lengthM!, 0)
  console.log(`     длина кандидата ${candidate.lengthM.toFixed(1)} м, итог ${actual.toFixed(1)} м, snapResult.totalM ${saved.snapResult!.totalM.toFixed(1)} м, snappedM ${saved.snapResult!.snappedM.toFixed(1)} м`)
  assert.ok(Math.abs(candidate.lengthM - actual) < 0.5, 'предпросмотр длины совпадает с результатом')
  assert.ok(Math.abs(saved.snapResult!.totalM - actual) < 0.5, 'totalM в уведомлении совпадает с итоговой длиной')
}
