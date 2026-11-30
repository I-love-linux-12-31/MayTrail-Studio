// Поиск совпадений по всему архиву (ФТ-10): какие треки участвуют, что
// считается парой, ход и отмена поиска, принятие пары и срок по ТЗ (раздел 8).
import assert from 'node:assert/strict'
import type { WholeArchiveProgress } from '../src/shared/archiveAlignment'
import type { Position } from '../src/shared/model'
import { searchArchiveSegment, searchWholeArchive } from '../src/main/archiveMatch'
import { readArchiveTrack, saveArchiveEdits } from '../src/main/archiveShift'
import { openDatabase } from '../src/main/database'
import { createNode, createRoute, createSegment, createVariant, polylineLengthM, setVariantSegments } from '../src/main/repository'

const METERS_PER_DEGREE = 111195
const EAST = METERS_PER_DEGREE * Math.cos(57 * Math.PI / 180)
/** Точка по смещению в метрах на восток и на север от начала. */
const at = (x: number, y: number): Position => [60 + x / EAST, 57 + y / METERS_PER_DEGREE]
/** Прямая с вершинами через 100 м; to < from — в обратную сторону. */
const eastward = (from: number, to: number, y: number): Position[] => {
  const count = Math.max(1, Math.round(Math.abs(to - from) / 100))
  return Array.from({ length: count + 1 }, (_, i) => at(from + (to - from) * i / count, y))
}

function createTrack(name: string, year: number, parts: Position[][], options: { isArchive?: boolean; doNotSnap?: boolean } = {}) {
  const route = createRoute({ name, year, isArchive: options.isArchive ?? true, doNotSnap: options.doNotSnap })
  const variant = createVariant({ routeId: route.id })
  const segments = parts.map(coordinates => {
    const [start, end] = [coordinates[0], coordinates[coordinates.length - 1]]
    return createSegment({ routeId: route.id, startNodeId: createNode(route.id, start[1], start[0]).id,
      endNodeId: createNode(route.id, end[1], end[0]).id, geometry: { type: 'LineString', coordinates } })
  })
  setVariantSegments(variant.id, segments.map(s => s.id))
  return { routeId: route.id, segmentId: segments[0].id, geometry: segments[0].geometry }
}

const idle = () => new AbortController().signal

export async function testWholeArchiveSearch(): Promise<void> {
  const source = createTrack('Исходный', 2020, [eastward(0, 2000, 0)], { doNotSnap: true })
  const full = createTrack('Рядом целиком', 2018, [eastward(0, 2000, 8)])
  const half = createTrack('Вторая половина', 2019, [[...eastward(1000, 2000, 20), at(2000, 600)]])
  const outAndBack = createTrack('Туда и обратно', 2016, [[...eastward(0, 2000, 6), ...eastward(2000, 0, -6)]])
  const spur = createTrack('С ответвлением', 2015, [[...eastward(2000, 1200, 4), at(1200, 200), ...eastward(1200, 0, 4)]])
  const sameYear = createTrack('Того же года', 2020, [eastward(0, 2000, -12)])
  createTrack('В стороне', 2017, [eastward(0, 2000, 5000)])
  createTrack('Поперёк', 2014, [[at(500, -500), at(500, 500)]])
  createTrack('В работе', 2027, [eastward(0, 2000, 1)], { isArchive: false })
  const request = { routeId: source.routeId, segmentId: source.segmentId, geometry: source.geometry, tolerance: 30 }

  const before = openDatabase().prepare('SELECT total_changes() AS n').get()
  const progress: WholeArchiveProgress[] = []
  const pairs = await searchWholeArchive(request, idle(), status => progress.push(status))
  assert.deepEqual(openDatabase().prepare('SELECT total_changes() AS n').get(), before, 'поиск ничего не меняет')

  const byKey = new Map(pairs.map(pair => [pair.key, pair]))
  const found = (track: { routeId: number }) => byKey.get(String(track.routeId))!
  assert.deepEqual([...byKey.keys()].sort(), [full, half, outAndBack, spur, sameYear].map(t => String(t.routeId)).sort())
  assert.ok(pairs.every(pair => pair.osmId === null && pair.deviationM <= 30 && pair.meanDeviationM <= pair.deviationM + 1e-6))

  assert.ok(found(full).overlap > 0.999 && !found(full).partial)
  assert.ok(Math.abs(found(full).meanDeviationM - 8) < 0.2, `среднее отклонение ${found(full).meanDeviationM}`)
  assert.equal(found(full).name, 'Рядом целиком')
  assert.equal(found(full).year, 2018)
  assert.ok(found(half).partial && found(half).overlap > 0.45 && found(half).overlap < 0.55, `половина: ${found(half).overlap}`)
  // Ближайшая точка такого трека скачет между проходами — пара всё равно целая.
  assert.ok(found(outAndBack).overlap > 0.99, `туда-обратно: ${found(outAndBack).overlap}`)
  // Ответвление, которого нет на участке, делит совпадение, а не отменяет его.
  assert.ok(found(spur).overlap > 0.55 && found(spur).overlap < 0.65, `ответвление: ${found(spur).overlap}`)

  const total = 7
  assert.equal(progress[0].checked, 0)
  assert.ok(progress.every(status => status.total === total))
  assert.equal(progress.at(-1)!.checked, total)
  assert.deepEqual(progress.flatMap(status => status.found), pairs)

  // Принятая пара сохраняется: концы участка остаются в своих узлах.
  const track = readArchiveTrack(source.routeId)
  const saved = saveArchiveEdits(source.routeId, track.version, { nodes: [], segments: [
    { id: source.segmentId, geometry: { type: 'LineString', coordinates: found(half).points }, state: 'snapped', osmWayId: null }
  ] })
  const points = saved.details.segments[0].geometry.coordinates
  assert.deepEqual([points[0], points.at(-1)], [source.geometry.coordinates[0], source.geometry.coordinates.at(-1)])
  assert.ok(points.some(([, lat]) => Math.abs(lat - at(0, 20)[1]) < 1e-9), 'середина легла на эталон')

  const strict = await searchWholeArchive({ ...request, tolerance: 10 }, idle(), () => {})
  assert.deepEqual(strict.map(pair => pair.key).sort(), [full, outAndBack, spur].map(t => String(t.routeId)).sort())

  const controller = new AbortController()
  await assert.rejects(searchWholeArchive(request, controller.signal, () => controller.abort()), { name: 'AbortError' })
  await assert.rejects(searchWholeArchive({ ...request, tolerance: 5 }, idle(), () => {}), /допуск/)
  await assert.rejects(searchWholeArchive({ ...request, segmentId: full.segmentId }, idle(), () => {}), /участок маршрута или архивного трека/)
}

export async function testNeighbourYearSearch(): Promise<void> {
  // Петля, у которой финиш идёт по стартовой улице, — обычный вид маршрута прогулки.
  const loop = (first: number, last: number): Position[] =>
    [...eastward(0, 2000, first), at(2000, 400), ...eastward(2000, 200, 400), ...eastward(200, 600, last)]
  const source = createTrack('Исходный', 2020, [loop(0, 0)])
  // В эталоне стартовый проход ближе к участку, чем финишный: ближайшая точка у финиша ведёт к старту.
  const neighbour = createTrack('Соседний', 2019, [loop(3, 10)])
  const found = await searchArchiveSegment({ routeId: source.routeId, segmentId: source.segmentId,
    geometry: source.geometry, tolerance: 30, year: 2019 }, idle(), () => {})
  assert.deepEqual(found.map(candidate => candidate.key), [String(neighbour.segmentId)])
  assert.ok(!found[0].partial && found[0].deviationM <= 10.5, `наибольшее отклонение ${found[0].deviationM}`)
  assert.ok(Math.abs(found[0].lengthM - polylineLengthM(source.geometry.coordinates)) < 30, `длина ${found[0].lengthM}`)
}

export async function testWholeArchiveSearchDuration(): Promise<void> {
  // 210 треков по 50 км с точками через 25 м, все в одном коридоре.
  const long = (shift: number): Position[] => Array.from({ length: 2001 }, (_, i) =>
    at(i * 25, 300 * Math.sin(i / 40) + shift + (i % 3)))
  let source!: ReturnType<typeof createTrack>
  openDatabase().transaction(() => {
    source = createTrack('Исходный', 2026, [long(0)])
    for (let i = 0; i < 210; i++) createTrack(`Трек ${i}`, 1984 + i % 42, [long(i % 20)])
  })()
  const started = Date.now()
  const pairs = await searchWholeArchive({ routeId: source.routeId, segmentId: source.segmentId, geometry: source.geometry, tolerance: 30 },
    idle(), () => {})
  const elapsed = Date.now() - started
  assert.equal(pairs.length, 210)
  assert.ok(pairs.every(pair => pair.overlap > 0.99))
  assert.ok(elapsed < 30_000, `поиск по 210 трекам занял ${elapsed} мс`)
  console.log(`     210 треков по 2001 точке: ${elapsed} мс`)
}
