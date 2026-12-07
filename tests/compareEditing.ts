// Правка в сравнении с архивом: правится либо архивный трек, либо текущий
// маршрут, второй служит ориентиром. Здесь — сторона текущего маршрута.
import assert from 'node:assert/strict'
import { archiveEdits, moveRouteDraft, replacedLine } from '../src/shared/archiveAlignment'
import type { Position } from '../src/shared/model'
import { searchArchiveSegment } from '../src/main/archiveMatch'
import { readArchiveTrack, readWorkingRoute, saveRouteEdits, shiftArchiveTrack, splitCompareSegment } from '../src/main/archiveShift'
import { manageRoute } from '../src/main/routeManagement'
import {
  createNode, createRoute, createSegment, createSurface, createVariant, listSurfacesBySegment, setVariantSegments
} from '../src/main/repository'

const METERS_PER_DEGREE = 111195
const EAST = METERS_PER_DEGREE * Math.cos(57 * Math.PI / 180)
const at = (x: number, y: number): Position => [60 + x / EAST, 57 + y / METERS_PER_DEGREE]
/** Прямая с вершинами через 100 м. */
const eastward = (from: number, to: number, y: number): Position[] => {
  const count = Math.max(1, Math.round(Math.abs(to - from) / 100))
  return Array.from({ length: count + 1 }, (_, i) => at(from + (to - from) * i / count, y))
}

const idle = () => new AbortController().signal

/** Рабочий маршрут: утверждённый вариант из двух участков, первый привязан к тропе. */
function createWorkingRoute() {
  const route = createRoute({ name: 'Текущий', year: 2027 })
  const [a, b, c] = [at(0, 0), at(1000, 0), at(2000, 0)].map(([lng, lat]) => createNode(route.id, lat, lng))
  const first = createSegment({ routeId: route.id, startNodeId: a.id, endNodeId: b.id, state: 'snapped', osmWayId: 'w1',
    geometry: { type: 'LineString', coordinates: eastward(0, 1000, 0) } })
  const second = createSegment({ routeId: route.id, startNodeId: b.id, endNodeId: c.id,
    geometry: { type: 'LineString', coordinates: eastward(1000, 2000, 0) } })
  createSurface({ segmentId: first.id, fromM: 0, toM: 1000, surface: 'trail', source: 'osm' })
  createSurface({ segmentId: second.id, fromM: 0, toM: 500, surface: 'asphalt', source: 'manual' })
  const variant = createVariant({ routeId: route.id, status: 'approved' })
  setVariantSegments(variant.id, [first.id, second.id])
  return { routeId: route.id, variantId: variant.id, first: first.id, second: second.id }
}

function createArchiveTrack(y: number) {
  const route = createRoute({ name: 'Майская', year: 2019, isArchive: true })
  const line = eastward(0, 2000, y)
  const segment = createSegment({ routeId: route.id, startNodeId: createNode(route.id, line[0][1], line[0][0]).id,
    endNodeId: createNode(route.id, line.at(-1)![1], line.at(-1)![0]).id, geometry: { type: 'LineString', coordinates: line } })
  const variant = createVariant({ routeId: route.id })
  setVariantSegments(variant.id, [segment.id])
  return { routeId: route.id, variantId: variant.id, segmentId: segment.id, geometry: segment.geometry }
}

export async function testCompareRouteEditing(): Promise<void> {
  const current = createWorkingRoute()
  const archive = createArchiveTrack(12)
  assert.throws(() => readWorkingRoute(archive.routeId), /маршрут в работе/)
  assert.throws(() => readArchiveTrack(current.routeId), /архивный трек/)

  // Ориентир для текущего маршрута — архивный трек, и наоборот.
  let snapshot = readWorkingRoute(current.routeId)
  const second = snapshot.details.segments.find(s => s.id === current.second)!
  const request = { routeId: current.routeId, segmentId: second.id, geometry: second.geometry, tolerance: 30, year: null }
  const [pair] = await searchArchiveSegment({ ...request, reference: { routeId: archive.routeId, variantId: archive.variantId } }, idle(), () => {})
  assert.ok(pair && !pair.partial && pair.osmId === null && Math.abs(pair.deviationM - 12) < 1, `пара на ориентире: ${pair?.deviationM}`)
  assert.equal(pair.name, 'Трек 2019 · Майская')
  const back = await searchArchiveSegment({ routeId: archive.routeId, segmentId: archive.segmentId, geometry: archive.geometry,
    tolerance: 30, year: null, reference: { routeId: current.routeId, variantId: current.variantId } }, idle(), () => {})
  assert.ok(back.length === 1 && !back[0].partial && back[0].name === 'Маршрут · Текущий', 'архивный трек ложится на текущий маршрут')
  await assert.rejects(searchArchiveSegment({ ...request, reference: { routeId: current.routeId, variantId: null } }, idle(), () => {}), /ориентир/)
  await assert.rejects(searchArchiveSegment({ ...request, reference: { routeId: archive.routeId, variantId: current.variantId } }, idle(), () => {}), /Вариант ориентира/)
  // Привязка рабочего маршрута к тропе меняет и покрытие — она остаётся в редакторе.
  await assert.rejects(searchArchiveSegment(request, idle(), () => {}), /в редакторе/)

  // Принятая пара — новая линия участка; утверждённый вариант уходит в черновик только с согласия.
  const aligned = { ...snapshot.details, segments: snapshot.details.segments.map(s => s.id === second.id
    ? replacedLine(s, { type: 'LineString', coordinates: pair.points }) : s) }
  const edits = archiveEdits(aligned, snapshot.details)
  assert.deepEqual(edits.segments.map(s => s.id), [second.id])
  assert.throws(() => saveRouteEdits(current.routeId, snapshot.version, edits, undefined), /подтвердите перевод в черновик/)
  assert.equal(readWorkingRoute(current.routeId).version, snapshot.version, 'без согласия ничего не записано')
  snapshot = saveRouteEdits(current.routeId, snapshot.version, edits, current.variantId)
  assert.equal(snapshot.details.variants[0].status, 'draft')
  const saved = snapshot.details.segments.find(s => s.id === second.id)!
  assert.deepEqual(saved.geometry.coordinates, pair.points)
  assert.deepEqual([saved.geometry.coordinates[0], saved.geometry.coordinates.at(-1)], [at(1000, 0), at(2000, 0)], 'концы остались в узлах')
  assert.ok(saved.geometry.coordinates.some(([, lat]) => Math.abs(lat - at(0, 12)[1]) < 1e-9), 'середина легла на ориентир')
  assert.equal(saved.state, 'not_snapped')
  assert.ok(Math.abs(listSurfacesBySegment(second.id)[0].toM - 500 * saved.lengthM / second.lengthM) < 1e-6, 'ручное покрытие растянуто')
  assert.throws(() => saveRouteEdits(current.routeId, 'старая версия', edits, undefined), /Маршрут изменился/)

  // Сдвиг — как в редакторе: соседний привязанный участок теряет привязку и покрытие OSM.
  const moved = moveRouteDraft(snapshot.details, [{ segmentId: second.id, offset: [0, 20 / METERS_PER_DEGREE] }])
  snapshot = saveRouteEdits(current.routeId, snapshot.version, archiveEdits(moved, snapshot.details), undefined)
  const first = snapshot.details.segments.find(s => s.id === current.first)!
  assert.deepEqual([first.state, first.osmWayId], ['snap_outdated', null])
  assert.deepEqual(first.geometry.coordinates.at(-1), snapshot.details.segments.find(s => s.id === second.id)!.geometry.coordinates[0])
  assert.deepEqual(listSurfacesBySegment(first.id), [], 'покрытие OSM снято')

  // Привязку к тропе и «не сопоставлен» сравнение рабочему маршруту не ставит.
  const forged = (patch: object) => ({ nodes: [], segments: [{ ...snapshot.details.segments.find(s => s.id === second.id)!, ...patch }] })
  assert.throws(() => saveRouteEdits(current.routeId, snapshot.version, forged({ state: 'snapped', osmWayId: 'w9' }), undefined), /в редакторе/)
  assert.throws(() => saveRouteEdits(current.routeId, snapshot.version, forged({ state: 'not_matched' }), undefined), /в редакторе/)
  assert.equal(readWorkingRoute(current.routeId).version, snapshot.version)
}

/** «Разделить» в сравнении и отметка «выровнен» у архивного трека (ФТ-10, макет R1). */
export async function testCompareSplitAndAligned(): Promise<void> {
  const archive = createArchiveTrack(20)
  let snapshot = readArchiveTrack(archive.routeId)
  assert.equal(snapshot.details.route.alignedAt, null)
  const line = archive.geometry.coordinates
  const cut = at(950, 20)
  const split = (version: string, extra: Record<string, unknown> = {}) => splitCompareSegment(archive.routeId,
    { version, segmentId: archive.segmentId, expected: line, index: 10, point: cut, ...extra })

  assert.throws(() => split('устарела'), /изменился/)
  assert.throws(() => split(snapshot.version, { expected: line.slice(1) }), /изменилась/)
  assert.throws(() => split(snapshot.version, { index: 0 }), /точку на линии/)

  // Линия не меняется: части в порядке варианта дают исходную ломаную с точкой разреза.
  snapshot = split(snapshot.version)
  const { segments, variants, nodes } = snapshot.details
  assert.equal(segments.length, 2)
  assert.equal(nodes.length, 3)
  const ordered = variants[0].segmentIds.map(id => segments.find(s => s.id === id)!)
  assert.equal(ordered[0].id, archive.segmentId)
  assert.deepEqual(ordered[0].geometry.coordinates.at(-1), cut)
  assert.deepEqual(ordered[1].geometry.coordinates[0], cut)
  assert.deepEqual([...ordered[0].geometry.coordinates, ...ordered[1].geometry.coordinates.slice(1)],
    [...line.slice(0, 10), cut, ...line.slice(10)])
  // Разделение — не выравнивание: линия та же.
  assert.equal(snapshot.details.route.alignedAt, null)

  // Сохранённый сдвиг второй части выравнивает трек.
  const shifted = shiftArchiveTrack(archive.routeId, snapshot.version, [{ segmentId: ordered[1].id, offset: [0.0001, 0] }])
  assert.notEqual(shifted.details.route.alignedAt, null)
  manageRoute(archive.routeId, { kind: 'aligned', value: false })
  assert.equal(readArchiveTrack(archive.routeId).details.route.alignedAt, null)
  manageRoute(archive.routeId, { kind: 'aligned', value: true })
  assert.notEqual(readArchiveTrack(archive.routeId).details.route.alignedAt, null)

  // Рабочий маршрут: отметки нет, разделение утверждённого варианта — только с согласия.
  const current = createWorkingRoute()
  assert.throws(() => manageRoute(current.routeId, { kind: 'aligned', value: true }), /архивному треку/)
  const working = readWorkingRoute(current.routeId)
  const second = working.details.segments.find(s => s.id === current.second)!
  const request = { version: working.version, segmentId: second.id, expected: second.geometry.coordinates, index: 3, point: at(1250, 0) }
  assert.throws(() => splitCompareSegment(current.routeId, request), /подтвердите перевод в черновик/)
  const saved = splitCompareSegment(current.routeId, { ...request, confirmedVariantId: current.variantId })
  assert.equal(saved.details.variants[0].status, 'draft')
  assert.equal(saved.details.variants[0].segmentIds.length, 3)
  // Ручное покрытие делится по точке разреза: 0–250 м остаётся, 250–500 м уходит во вторую часть.
  const parts = saved.details.variants[0].segmentIds.slice(1).map(id => saved.details.segments.find(s => s.id === id)!)
  assert.deepEqual(parts.map(p => p.surfaces.map(s => [s.surface, Math.round(s.fromM), Math.round(s.toM)])),
    [[['asphalt', 0, 250]], [['asphalt', 0, 250]]])
}
