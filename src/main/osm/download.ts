import { net } from 'electron'
import { isPosition, type Position, type Surface } from '@shared/model'
import type { District, OsmDownloadStatus } from '@shared/osm'
import { openDatabase } from '../database'
import { getOsmMeta, getSettings, replaceOsmWays, updateSettings, type OsmWayInput } from '../repository'

function validateDistrict(value: unknown): District {
  if (!value || typeof value !== 'object') throw new Error('Укажите границы района')
  const { minLat, minLng, maxLat, maxLng } = value as District
  if (!isPosition([minLng, minLat]) || !isPosition([maxLng, maxLat]) || minLat >= maxLat || minLng >= maxLng) {
    throw new Error('Проверьте границы района: юг и запад должны быть меньше севера и востока')
  }
  if (maxLat - minLat > 2 || maxLng - minLng > 2) throw new Error('Выберите район до 2° по каждой стороне')
  return { minLat, minLng, maxLat, maxLng }
}

function cells(d: District): string[] {
  const rows = Math.ceil((d.maxLat - d.minLat) / 0.2)
  const cols = Math.ceil((d.maxLng - d.minLng) / 0.25)
  const lat = (i: number) => d.minLat + (d.maxLat - d.minLat) * i / rows
  const lng = (i: number) => d.minLng + (d.maxLng - d.minLng) * i / cols
  const result: string[] = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) result.push([lat(row), lng(col), lat(row + 1), lng(col + 1)].join(','))
  }
  return result
}

function surfaceOf(tags: Record<string, string>): Surface {
  if (['asphalt', 'concrete', 'paved', 'paving_stones'].includes(tags.surface)) return 'asphalt'
  if (['ground', 'dirt', 'earth', 'gravel', 'fine_gravel', 'compacted', 'unpaved', 'sand'].includes(tags.surface)) return 'ground'
  return tags.highway === 'path' ? 'trail' : 'unknown'
}

export function parseWays(body: string): OsmWayInput[] {
  const data = JSON.parse(body)
  if (!Array.isArray(data.elements) || data.remark) throw new Error(data.remark || 'Неполный ответ Overpass')
  return data.elements.map((way: { id: number; type: string; tags: Record<string, string>; geometry: {lat: number; lon: number}[] }) => {
    if (way.type !== 'way' || !Number.isSafeInteger(way.id) || !way.tags?.highway || !Array.isArray(way.geometry)) {
      throw new Error('Overpass вернул дорогу без геометрии')
    }
    const coordinates: Position[] = way.geometry.map(point => [point.lon, point.lat])
    if (coordinates.length < 2 || !coordinates.every(isPosition)) throw new Error('Некорректные координаты дороги OSM')
    return { osmId: String(way.id), tags: way.tags, surface: surfaceOf(way.tags), geometry: { type: 'LineString', coordinates } }
  })
}

function requestBody(url: string, signal: AbortSignal): Promise<string> {
  if (signal.aborted) return Promise.reject(new Error('Загрузка остановлена'))
  return new Promise((resolve, reject) => {
    const request = net.request(url)
    const stop = () => { request.abort(); fail(new Error('Загрузка остановлена')) }
    const timer = setTimeout(() => { request.abort(); fail(new Error('Истекло время ожидания OSM')) }, 65000)
    function cleanup() { clearTimeout(timer); signal.removeEventListener('abort', stop) }
    function fail(e: Error) { cleanup(); reject(e) }
    signal.addEventListener('abort', stop, { once: true })
    request.setHeader('User-Agent', 'MayTrailStudio (+https://github.com/I-love-linux-12-31/MayTrail-Studio)')
    request.on('error', fail)
    request.on('response', response => {
      if (response.statusCode !== 200) {
        const message = `HTTP ${response.statusCode}`
        const permanent = [400, 413].includes(response.statusCode)
        fail(permanent ? new QueryError(message) : new Error(message))
        request.abort()
        return
      }
      const chunks: Buffer[] = []
      let bytes = 0
      response.on('data', (part: Buffer) => {
        bytes += part.length
        if (bytes > 64 * 1024 * 1024) { fail(new QueryError('Слишком большой ответ OSM. Уменьшите район')); request.abort(); return }
        chunks.push(part)
      })
      response.on('aborted', () => fail(new Error('Соединение прервано')))
      response.on('error', fail)
      response.on('end', () => {
        cleanup()
        resolve(Buffer.concat(chunks).toString('utf8'))
      })
    })
    request.end()
  })
}

class QueryError extends Error {}

export class OverpassUnavailable extends Error {}

function waitForRetry(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    function finish() {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, 30_000)
    signal.addEventListener('abort', finish, { once: true })
    if (signal.aborted) finish()
  })
}

const endpoints = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter'
]

/** После переключения следующие части запрашиваются на последнем ответившем сервере. */
export function createOverpassFetcher(read = requestBody) {
  let preferred = 0
  return async (bounds: string, signal: AbortSignal): Promise<OsmWayInput[]> => {
    const query = '[out:json][timeout:45];way["highway"]["area"!="yes"](' + bounds + ');out tags geom qt;'
    const failures: string[] = []
    for (let offset = 0; offset < endpoints.length; offset++) {
      if (signal.aborted) throw new Error('Загрузка остановлена')
      const index = (preferred + offset) % endpoints.length
      const endpoint = endpoints[index]
      try {
        const body = await read(endpoint + '?data=' + encodeURIComponent(query), signal)
        const ways = parseWays(body)
        preferred = index
        return ways
      } catch (reason) {
        if (signal.aborted || reason instanceof QueryError) throw reason
        const message = reason instanceof Error ? reason.message : String(reason)
        failures.push(new URL(endpoint).hostname + ' — ' + message)
      }
    }
    throw new OverpassUnavailable('Серверы Overpass не вернули дороги. Повторите загрузку позже. ' + failures.join('. '))
  }
}

let controller: AbortController | null = null
let error: string | null = null
let retrying = false

export function osmStatus(): OsmDownloadStatus {
  const db = openDatabase()
  const s = getSettings()
  const district = { minLat: s.districtMinLat, minLng: s.districtMinLng, maxLat: s.districtMaxLat, maxLng: s.districtMaxLng }
  const { updatedAt } = getOsmMeta()
  const stored = db.prepare('SELECT district FROM osm_meta WHERE id=1').pluck().get() as string | null
  const completed = db.prepare('SELECT count(*) FROM osm_download_part WHERE district=?').pluck().get(JSON.stringify(district)) as number
  return { running: controller !== null, retrying, completed, total: cells(district).length, error, updatedAt,
    district, loadedDistrict: stored ? JSON.parse(stored) : null }
}

export function stopOsmDownload(): void { controller?.abort() }

export function startOsmDownload(input: unknown, fetchWays = createOverpassFetcher(), pause = waitForRetry): OsmDownloadStatus {
  if (controller) throw new Error('Загрузка уже идёт')
  const district = validateDistrict(input)
  const key = JSON.stringify(district)
  const db = openDatabase()
  db.transaction(() => {
    updateSettings({ districtMinLat: district.minLat, districtMinLng: district.minLng, districtMaxLat: district.maxLat, districtMaxLng: district.maxLng })
    db.prepare('DELETE FROM osm_download_part WHERE district <> ?').run(key)
  })()
  const job = new AbortController()
  controller = job
  error = null
  async function run() {
    const areas = cells(district)
    for (const [index, bounds] of areas.entries()) {
      if (db.prepare('SELECT 1 FROM osm_download_part WHERE part=?').get(index)) continue
      let ways: OsmWayInput[]
      try {
        ways = await fetchWays(bounds, job.signal)
      } catch (reason) {
        if (!(reason instanceof OverpassUnavailable) || job.signal.aborted) throw reason
        retrying = true
        await pause(job.signal)
        retrying = false
        if (job.signal.aborted) return
        ways = await fetchWays(bounds, job.signal)
      }
      if (job.signal.aborted) return
      db.prepare('INSERT INTO osm_download_part VALUES (?, ?, ?)').run(key, index, JSON.stringify(ways))
    }
    // Один путь может пересекать несколько частей района. Публикуем целый снимок.
    const ways = new Map<string, OsmWayInput>()
    for (const row of db.prepare('SELECT ways FROM osm_download_part ORDER BY part').iterate() as Iterable<{ways: string}>) {
      for (const way of JSON.parse(row.ways) as OsmWayInput[]) ways.set(way.osmId, way)
    }
    db.transaction(() => {
      replaceOsmWays([...ways.values()])
      db.prepare('UPDATE osm_meta SET district=? WHERE id=1').run(key)
      db.prepare('DELETE FROM osm_download_part').run()
    })()
  }
  void run().catch(reason => { if (!job.signal.aborted) error = reason instanceof Error ? reason.message : String(reason) })
    .finally(() => { retrying = false; controller = null })
  return osmStatus()
}
