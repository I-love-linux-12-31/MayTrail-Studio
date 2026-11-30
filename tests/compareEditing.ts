// Правка в сравнении с архивом: правится либо архивный трек, либо текущий
// маршрут, второй служит ориентиром. Здесь — сторона текущего маршрута.
import assert from 'node:assert/strict'
import { archiveEdits, moveRouteDraft, replacedLine } from '../src/shared/archiveAlignment'
import type { Position } from '../src/shared/model'
import { searchArchiveSegment } from '../src/main/archiveMatch'
import { readArchiveTrack, readWorkingRoute, saveRouteEdits } from '../src/main/archiveShift'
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
