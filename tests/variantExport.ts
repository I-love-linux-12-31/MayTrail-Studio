import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { exportVariants } from '../src/main/variantExport'
import { createNode, createRoute, createSegment, createVariant, setVariantSegments } from '../src/main/repository'
import type { Node } from '../src/shared/model'

export async function testVariantExport(): Promise<void> {
  const route = createRoute({ name: 'Маршрут & лес', year: 2027 })
  const node = (lng: number) => createNode(route.id, 57, lng)
  const [start, junction, finishA, finishB] = [60, 61, 62, 63].map(node)
  const segment = (a: Node, b: Node) => createSegment({ routeId: route.id, startNodeId: a.id, endNodeId: b.id,
    geometry: { type: 'LineString', coordinates: [[a.lng, a.lat], [b.lng, b.lat]] } })
  const common = segment(junction, start)
  const a = createVariant({ routeId: route.id })
  const b = createVariant({ routeId: route.id, name: 'B/лес' })
  setVariantSegments(a.id, [common.id, segment(junction, finishA).id])
  setVariantSegments(b.id, [common.id, segment(finishB, junction).id])
  const folder = await mkdtemp(join(tmpdir(), 'maytrail-export-'))
  const request = { routeId: route.id, folder, variantIds: [a.id, b.id], formats: ['gpx', 'kml', 'kmz'] }
  try {
    const paths = await exportVariants(request)
    assert.equal(paths.length, 6)
    for (const [index, letter] of ['A', 'B'].entries()) {
      const [gpxPath, kmlPath, kmzPath] = paths.slice(index * 3, index * 3 + 3)
      assert.match(basename(gpxPath), new RegExp('2027_' + letter + '_'))
      const gpx = await readFile(gpxPath, 'utf8')
      const kml = await readFile(kmlPath, 'utf8')
      const end = index ? 63 : 62
      assert.deepEqual([...gpx.matchAll(/<trkpt lat="57" lon="(\d+)"/g)].map(m => Number(m[1])), [60, 61, end])
      assert.ok(kml.includes(`<coordinates>60,57 61,57 ${end},57</coordinates>`))
      for (const xml of [gpx, kml]) {
        assert.ok(xml.includes('Маршрут &amp; лес'))
        assert.ok(xml.includes('Год: 2027'))
        assert.ok(xml.includes(index ? 'Вариант: B/лес' : 'Вариант: Вариант A'))
        assert.ok(xml.includes('OpenStreetMap'))
      }
      const kmz = await readFile(kmzPath)
      assert.equal(kmz.subarray(30, 37).toString(), 'doc.kml')
      assert.equal(inflateRawSync(kmz.subarray(37, 37 + kmz.readUInt32LE(18))).toString(), kml)
    }
    for (const path of paths) await rm(path)
    const conflict = paths[4]
    await writeFile(conflict, 'исходный файл')
    await assert.rejects(exportVariants(request), /уже существует/)
    assert.deepEqual(await readdir(folder), [basename(conflict)])
    assert.equal(await readFile(conflict, 'utf8'), 'исходный файл')
    await assert.rejects(exportVariants({ ...request, variantIds: [a.id, 999999] }), /отсутствует/)
    assert.deepEqual(await readdir(folder), [basename(conflict)])
    setVariantSegments(a.id, [common.id, segment(finishA, finishB).id])
    const parts = await exportVariants({ ...request, variantIds: [a.id], formats: ['gpx', 'kml'] })
    assert.equal((await readFile(parts[0], 'utf8')).match(/<trkseg>/g)?.length, 2)
    assert.ok((await readFile(parts[1], 'utf8')).includes('<MultiGeometry>'))
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}
