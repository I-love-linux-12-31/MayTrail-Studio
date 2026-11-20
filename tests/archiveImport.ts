import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { searchArchiveSegment } from '../src/main/archiveMatch'
import { lineMatcher } from '../src/main/osm/snapping'
import { readArchiveTrack, shiftArchiveTrack } from '../src/main/archiveShift'
import { inspectGpxPaths } from '../src/main/gpx/gpxIpc'
import { importGpxFiles } from '../src/main/gpx/importGpx'
import { parseGpx } from '../src/main/gpx/parseGpx'
import { createEmptyRoute } from '../src/main/routeDrawing'
import { openRouteEditor } from '../src/main/routeHistory'
import { manageRoute } from '../src/main/routeManagement'
import { listRoutes } from '../src/main/repository'
import { getRouteDetails } from '../src/main/routeOverview'
import { editRouteSegment } from '../src/main/segmentEditing'
import { exportVariants } from '../src/main/variantExport'
import { archiveEdits, editArchiveVertex } from '../src/shared/archiveAlignment'
import { variantLines } from '../src/shared/variantPath'

export async function testArchiveImport() {
  const folder = await mkdtemp(join(tmpdir(), 'maytrail-gpx-archive-'))
  try {
    const nested = join(folder, 'вложенная')
    await mkdir(nested)
    const xml = `<gpx><metadata><time>2020-03-09T08:00:00Z</time></metadata>
      <trk><name>Две части</name><trkseg><trkpt lat="57" lon="60"><time>2014-03-09T08:00:00Z</time></trkpt>
      <trkpt lat="57" lon="60"/><trkpt lat="57" lon="60.01"/></trkseg>
      <trkseg><trkpt lat="57.1" lon="60.1"/><trkpt lat="57.1" lon="60.11"/></trkseg></trk>
      <rte><name>Ещё один</name><rtept lat="57" lon="60"/><rtept lat="57" lon="61"/></rte><wpt lat="57" lon="60"/></gpx>`
    const broken = '<gpx><trk></rte></gpx>'
    const goodPath = join(nested, 'маршруты_2012.GPX')
    await writeFile(goodPath, xml)
    await writeFile(join(folder, 'ошибка_2011.gpx'), broken)
    const picked = await inspectGpxPaths([folder, goodPath])
    assert.equal(picked.length, 2)
    assert.equal(picked.find(f => f.path === goodPath)?.trackYear, 2014)
    const result = importGpxFiles([{ fileName: 'маршруты.gpx', content: xml }, { fileName: 'ошибка.gpx', content: broken }], 2015)
    assert.equal(result.importedRoutes, 2)
    assert.equal(result.files[0].waypointCount, 1)
    assert.match(result.files[1].error!, /тег/)
    assert.equal(result.files[0].destination, 'archive')
    const [entry, other] = result.files[0].routes
    assert.notEqual(entry.routeId, other.routeId)
    assert.equal(entry.pointCount, 5)
    const id = entry.routeId!
    manageRoute(id, { kind: 'year', year: 2016 })
    const archive = getRouteDetails(id)
    assert.equal(archive.route.year, 2016)
    const expected = parseGpx(xml).entities[0].segments
    assert.deepEqual(variantLines(archive.segments).map(line => line.coordinates), expected)
    assert.ok(entry.lengthM! < 2000)
    const [file] = await exportVariants({ routeId: id, folder, formats: ['gpx'], variantIds: [archive.variants[0].id] })
    assert.deepEqual(parseGpx(await readFile(file, 'utf8')).entities[0].segments, expected)
    const workId = createEmptyRoute({ archiveFrom: id, year: 2027, name: 'Копия трека', doNotSnap: true })
    const work = openRouteEditor(workId)
    assert.equal(work.route.isArchive, false)
    assert.deepEqual(work.variants.map(v => v.status), ['draft'])
    assert.ok(work.nodes.every(n => !archive.nodes.some(a => a.id === n.id)))
    assert.deepEqual(variantLines(work.segments).map(line => line.coordinates), expected)
    const segment = work.segments[1]
    const edited = editRouteSegment(workId, { kind: 'split', segmentId: segment.id, variantId: work.variants[0].id,
      expected: segment.geometry.coordinates, index: 1, point: [60.105, 57.1] })
    assert.equal(edited.segments.length, 3)
    assert.deepEqual(getRouteDetails(id), archive)

    const workingBeforeShift = getRouteDetails(workId)
    const initial = readArchiveTrack(id)
    // Только последняя часть выйдет за пределы карты: сдвиг первых узлов тоже должен откатиться.
    assert.throws(() => shiftArchiveTrack(id, initial.version, [119.95, 0]), /границы карты/)
    assert.deepEqual(readArchiveTrack(id), initial)
    const shifted = shiftArchiveTrack(id, initial.version, [0.001, -0.002])
    assert.deepEqual(variantLines(shifted.details.segments).map(line => line.coordinates),
      expected.map(line => line.map(([lng, lat]) => [lng + 0.001, lat - 0.002])))
    assert.deepEqual(shifted.details.nodes, archive.nodes.map(n => ({ ...n, lng: n.lng + 0.001, lat: n.lat - 0.002 })))
    assert.throws(() => shiftArchiveTrack(id, initial.version, [0.001, -0.002]), /Трек изменился/)
    assert.throws(() => shiftArchiveTrack(workId, shifted.version, [0.001, 0]), /архивный трек/)
    assert.deepEqual(getRouteDetails(workId), workingBeforeShift)

    // В архивной копии две половины разделённой линии имеют общий узел.
    manageRoute(workId, { kind: 'archive' })
    const copy = readArchiveTrack(workId)
    const [detached, head, tail] = copy.details.segments
    assert.equal(head.endNodeId, tail.startNodeId)
    const withPoint = editArchiveVertex(copy.details, head.id, { kind: 'insert', index: 1, point: [60.103, 57.101] })
    assert.deepEqual(withPoint.segments[1].geometry.coordinates, [head.geometry.coordinates[0], [60.103, 57.101], head.geometry.coordinates[1]])
    assert.equal(withPoint.nodes, copy.details.nodes)
    assert.equal(withPoint.segments[2], tail)
    assert.deepEqual(archiveEdits(withPoint, copy.details).segments.map(s => s.id), [head.id])
    assert.equal(editArchiveVertex(withPoint, head.id, { kind: 'remove', index: 2 }), withPoint)
    assert.equal(editArchiveVertex(withPoint, head.id, { kind: 'move', index: 0, point: [60, 57] }), withPoint)
    const restored = editArchiveVertex(withPoint, head.id, { kind: 'remove', index: 1 })
    assert.deepEqual(restored.segments[1].geometry, head.geometry)
    const delta = { segmentId: head.id, offset: [0.01, 0.02] }
    assert.throws(() => shiftArchiveTrack(workId, copy.version, [{ ...delta, segmentId: archive.segments[0].id }]), /отсутствует/)
    const moved = shiftArchiveTrack(workId, copy.version, [delta]).details
    const [independent, selected, adjacent] = moved.segments
    assert.deepEqual(independent, detached)
    assert.deepEqual(selected.geometry.coordinates, head.geometry.coordinates.map(([x, y]) => [x + 0.01, y + 0.02]))
    assert.deepEqual(adjacent.geometry.coordinates[0], selected.geometry.coordinates.at(-1))
    assert.deepEqual(adjacent.geometry.coordinates.slice(1), tail.geometry.coordinates.slice(1))
    assert.deepEqual(moved.nodes, copy.details.nodes.map(n => n.id === head.startNodeId || n.id === head.endNodeId
      ? { ...n, lng: n.lng + 0.01, lat: n.lat + 0.02 } : n))

    // Архивный маршрут с запретом OSM всё ещё сопоставляется с соседним годом.
    const query = { routeId: workId, segmentId: detached.id, geometry: shifted.details.segments[0].geometry, year: 2016, tolerance: 100 }
    const signal = new AbortController().signal
    await assert.rejects(() => searchArchiveSegment({ ...query, year: null }, signal, () => {}), /OSM отключена/)
    const alternatives = await searchArchiveSegment(query, signal, () => {})
    assert.ok(alternatives.length > 0)
    assert.ok(alternatives.every(item => item.osmId === null))
    const nearby = lineMatcher({ type: 'LineString', coordinates: [[60, 57], [60.05, 57]] }, 25, true)
    const partial = nearby.match({ type: 'LineString', coordinates: [[60.015, 57.0001], [60.035, 57.0001]] })
    assert.ok(partial?.partial)
    assert.deepEqual(partial.points[0], [60, 57])
    assert.deepEqual(partial.points.at(-1), [60.05, 57])
    assert.ok(partial.deviationM <= 25)

    const before = listRoutes(true)
    const direct = importGpxFiles([{ fileName: 'рабочие.gpx', content: xml }], 1984, 'work')
    const added = listRoutes(true).filter(route => !before.some(old => old.id === route.id))
    assert.deepEqual(added.map(route => route.id).sort(), direct.files[0].routes.map(route => route.routeId).sort())
    assert.equal(added.length, 2)
    assert.ok(added.every(route => route.year === 1984 && !route.isArchive))
    assert.equal(direct.files[0].destination, 'work')
    const editor = openRouteEditor(direct.files[0].routes[0].routeId!)
    assert.deepEqual(editor.variants.map(variant => variant.status), ['draft'])
    assert.deepEqual(variantLines(editor.segments).map(line => line.coordinates), expected)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
