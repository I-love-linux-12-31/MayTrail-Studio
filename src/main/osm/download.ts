import { net } from 'electron'
import { requireDownloadConnection } from '../offline/connection'
import { isPosition, type Position, type Surface } from '@shared/model'
import type { District, OsmDownloadStatus } from '@shared/osm'
import { openDatabase } from '../database'
import { bboxOf, getOsmMeta, getSettings, replaceOsmWays, updateSettings, type OsmWayInput } from '../repository'

function validateDistrict(value: unknown): District {
  if (!value || typeof value !== 'object') throw new Error('Укажите границы района')
  const { minLat, minLng, maxLat, maxLng } = value as District
  if (!isPosition([minLng, minLat]) || !isPosition([maxLng, maxLat]) || minLat >= maxLat || minLng >= maxLng) {
    throw new Error('Проверьте границы района: юг и запад должны быть меньше севера и востока')
  }
  if (maxLat - minLat > 2 || maxLng - minLng > 2) throw new Error('Выберите район до 2° по каждой стороне')
  return { minLat, minLng, maxLat, maxLng }
}

interface Part extends District { id: number }

function cells(d: District): Part[] {
  const rows = Math.ceil((d.maxLat - d.minLat) / 0.2)
  let cols = Math.ceil((d.maxLng - d.minLng) / 0.25)
  // Раньше такой район был одной ячейкой с номером 0. Оставляем этот номер
  // за старой полной копией, чтобы после обновления не запрашивать её повторно.
  const singleLegacyCell = rows === 1 && cols === 1
  if (singleLegacyCell) cols = 2
  const lat = (i: number) => d.minLat + (d.maxLat - d.minLat) * i / rows
  const lng = (i: number) => d.minLng + (d.maxLng - d.minLng) * i / cols
  const result: Part[] = []
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      result.push({ id: (singleLegacyCell ? 1 : 0) + row * cols + col, minLat: lat(row), minLng: lng(col), maxLat: lat(row + 1), maxLng: lng(col + 1) })
    }
  }
  return result
}

// Границы ячеек и их номера совпадают с предыдущими версиями загрузчика.
function pendingBatches(district: District, completed: Set<number>): Part[][] {
  const batches: Part[][] = []
  const parts = cells(district)
  if (parts[0].id === 1 && completed.has(0)) return batches
  for (const part of parts) {
    if (completed.has(part.id)) continue
    const batch = batches.at(-1)
    const previous = batch?.at(-1)
    if (batch && batch.length < 4 && previous?.minLat === part.minLat && previous.maxLng === part.minLng) {
      batch.push(part)
    } else {
      batches.push([part])
    }
  }
  return batches
}

export function surfaceOf(tags: Record<string, string>): Surface {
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

export function requestBody(url: string, signal: AbortSignal, timeoutMs = 65_000): Promise<string> {
  if (signal.aborted) return Promise.reject(new Error('Загрузка остановлена'))
  return new Promise((resolve, reject) => {
    const request = net.request(url)
    const stop = () => { request.abort(); fail(new Error('Загрузка остановлена')) }
    const timer = setTimeout(() => { request.abort(); fail(new GatewayError('Истекло время ожидания OSM')) }, timeoutMs)
    function cleanup() { clearTimeout(timer); signal.removeEventListener('abort', stop) }
    function fail(e: Error) { cleanup(); reject(e) }
    signal.addEventListener('abort', stop, { once: true })
    request.setHeader('User-Agent', 'MayTrailStudio (+https://github.com/I-love-linux-12-31/MayTrail-Studio)')
    request.on('error', fail)
    request.on('response', response => {
      if (response.statusCode !== 200) {
        const message = `HTTP ${response.statusCode}`
        if (response.statusCode === 413) fail(new AreaTooLarge(message))
        else if ([502, 503, 504].includes(response.statusCode)) fail(new GatewayError(message))
        else fail(response.statusCode === 400 ? new QueryError(message) : new Error(message))
        request.abort()
        return
      }
      const chunks: Buffer[] = []
      let bytes = 0
      response.on('data', (part: Buffer) => {
        bytes += part.length
        if (bytes > 64 * 1024 * 1024) { fail(new AreaTooLarge('Слишком большой ответ OSM. Уменьшите район')); request.abort(); return }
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
/** Overpass отказал из-за объёма ответа: запрос нужно разбить на части. */
export class AreaTooLarge extends QueryError {}

class GatewayError extends Error {}

export class OverpassUnavailable extends Error {
  constructor(message: string, readonly retryableGateway = false) {
    super(message)
  }
}

export function waitForRetry(signal: AbortSignal, delayMs = 30_000): Promise<void> {
  return new Promise(resolve => {
    function finish() {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, delayMs)
    signal.addEventListener('abort', finish, { once: true })
    if (signal.aborted) finish()
  })
}

const endpoints = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter'
]

/** После переключения следующие части запрашиваются на последнем ответившем сервере. */
export function createOverpassFetcher(read = requestBody, mode: 'district' | 'editor' = 'district') {
  let preferred = 0
  return async (bounds: string, signal: AbortSignal): Promise<OsmWayInput[]> => {
    const limits = mode === 'editor' ? '[timeout:8][maxsize:33554432]' : '[timeout:45]'
    const query = '[out:json]' + limits + ';way["highway"]["area"!="yes"](' + bounds + ');out tags geom qt;'
    const failures: string[] = []
    let allGatewaysFailed = true
    for (let offset = 0; offset < endpoints.length; offset++) {
      if (signal.aborted) throw new Error('Загрузка остановлена')
      requireDownloadConnection()
      const index = (preferred + offset) % endpoints.length
      const endpoint = endpoints[index]
      try {
        const body = await read(endpoint + '?data=' + encodeURIComponent(query), signal, mode === 'editor' ? 12_000 : 65_000)
        const ways = parseWays(body)
        preferred = index
        return ways
      } catch (reason) {
        if (signal.aborted || reason instanceof QueryError) throw reason
        requireDownloadConnection()
        const message = reason instanceof Error ? reason.message : String(reason)
        if (!(reason instanceof GatewayError)) allGatewaysFailed = false
        failures.push(new URL(endpoint).hostname + ' — ' + message)
      }
    }
    throw new OverpassUnavailable('Серверы Overpass не вернули дороги. Повторите загрузку позже. ' + failures.join('. '), allGatewaysFailed)
  }
}

let controller: AbortController | null = null
let error: string | null = null
let retrying = false
let requestingDistrict = false

export function osmStatus(): OsmDownloadStatus {
  const db = openDatabase()
  const s = getSettings()
  const district = { minLat: s.districtMinLat, minLng: s.districtMinLng, maxLat: s.districtMaxLat, maxLng: s.districtMaxLng }
  const { updatedAt } = getOsmMeta()
  const stored = db.prepare('SELECT district FROM osm_meta WHERE id=1').pluck().get() as string | null
  const completed = db.prepare('SELECT count(*) FROM osm_download_part WHERE district=?').pluck().get(JSON.stringify(district)) as number
  return { running: controller !== null, requestingDistrict, retrying, completed, total: cells(district).length, error, updatedAt,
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
    const completed = db.prepare('SELECT part FROM osm_download_part WHERE district=?').pluck().all(key) as number[]
    const publish = db.transaction((ways: OsmWayInput[]) => {
      replaceOsmWays(ways)
      db.prepare('UPDATE osm_meta SET district=? WHERE id=1').run(key)
      db.prepare('DELETE FROM osm_download_part WHERE district=?').run(key)
    })
    let batches = pendingBatches(district, new Set(completed))
    if (completed.length === 0) {
      requestingDistrict = true
      let ways: OsmWayInput[] | undefined
      try {
        const bounds = [district.minLat, district.minLng, district.maxLat, district.maxLng].join(',')
        ways = await fetchWays(bounds, job.signal)
      } catch (reason) {
        if (job.signal.aborted) return
        if (!(reason instanceof OverpassUnavailable || reason instanceof AreaTooLarge)) throw reason
      } finally {
        requestingDistrict = false
      }
      if (job.signal.aborted) return
      if (ways) {
        publish(ways)
        return
      }
      // В узком районе одна группа может покрывать весь исходный запрос.
      if (batches.length === 1) {
        const [row] = batches
        const middle = Math.ceil(row.length / 2)
        batches = [row.slice(0, middle), row.slice(middle)]
      }
    }
    const insert = db.prepare('INSERT INTO osm_download_part (district, part, ways) VALUES (?, ?, ?)')
    const save = db.transaction((batch: Part[], ways: OsmWayInput[]) => {
      const indexed = ways.map(way => ({ way, box: bboxOf(way.geometry) }))
      for (const part of batch) {
        const matches = indexed.filter(({box}) => box.maxLat >= part.minLat && box.minLat <= part.maxLat &&
          box.maxLng >= part.minLng && box.minLng <= part.maxLng)
        insert.run(key, part.id, JSON.stringify(matches.map(item => item.way)))
      }
    })
    async function downloadBatch(batch: Part[]): Promise<void> {
      const first = batch[0], last = batch[batch.length - 1]
      const bounds = [first.minLat, first.minLng, last.maxLat, last.maxLng].join(',')
      for (let attempt = 0; !job.signal.aborted; attempt++) {
        try {
          const ways = await fetchWays(bounds, job.signal)
          if (!job.signal.aborted) save(batch, ways)
          return
        } catch (reason) {
          if (job.signal.aborted) return
          const temporary = reason instanceof OverpassUnavailable
          if (!temporary && !(reason instanceof AreaTooLarge)) throw reason
          if (temporary) {
            if (attempt === 2) throw reason
            retrying = true
            await pause(job.signal, 30_000 * (attempt + 1))
            retrying = false
            if (job.signal.aborted) return
          }
          if (batch.length > 1) {
            const middle = Math.ceil(batch.length / 2)
            await downloadBatch(batch.slice(0, middle))
            await downloadBatch(batch.slice(middle))
            return
          }
          if (!temporary) throw reason
        }
      }
    }
    for (const batch of batches) {
      await downloadBatch(batch)
      if (job.signal.aborted) return
    }
    // Один путь может пересекать несколько частей района. Публикуем целый снимок.
    const ways = new Map<string, OsmWayInput>()
    for (const row of db.prepare('SELECT ways FROM osm_download_part WHERE district=? ORDER BY part').iterate(key) as Iterable<{ways: string}>) {
      for (const way of JSON.parse(row.ways) as OsmWayInput[]) ways.set(way.osmId, way)
    }
    publish([...ways.values()])
  }
  void run().catch(reason => { if (!job.signal.aborted) error = reason instanceof Error ? reason.message : String(reason) })
    .finally(() => { retrying = false; controller = null })
  return osmStatus()
}
