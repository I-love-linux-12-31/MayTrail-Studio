// Заблаговременная загрузка области для работы без интернета (ФТ-06, ФТ-15):
// сначала дороги и тропы OSM для привязки, затем тайлы выбранных подложек.
//
// Тропы сохраняются в кэш «вне района» ячейками 1/50° (trailCells.ts): эти же
// ключи проверяет привязка участка, поэтому подготовленная область больше не
// запрашивается. Ячейки внутри загруженного района пропускаются. Тайлы идут
// обычным путём сервиса тайлов — с записью в кэш и вытеснением по лимиту;
// уже сохранённые не скачиваются заново.
//
// Загрузка одна на приложение; интерфейс опрашивает состояние, как и загрузку
// района (osm/download.ts).

import { OfflineDownloadError } from './connection'
import { TILE_LAYERS, type TileLayer } from '@shared/model'
import {
  PREFETCH_MAX_SPAN_DEG,
  PREFETCH_MAX_TILES,
  PREFETCH_MAX_ZOOM,
  PREFETCH_MIN_ZOOM,
  type AreaPrefetchEstimate,
  type AreaPrefetchRequest,
  type AreaPrefetchStatus,
  type LayerPrefetchEstimate
} from '@shared/offline'
import type { District } from '@shared/osm'
import { rangeSize, tileRanges, type TileRange } from '@shared/tileGrid'
import { tileLayerDef } from '@shared/tileLayers'
import {
  countTilesInRange,
  getLoadedDistrict,
  getSettings,
  hasEditorCell,
  saveEditorCells,
  tileSizeSample,
  totalTileBytes,
  type OsmWayInput
} from '../repository'
import { AreaTooLarge, createOverpassFetcher, osmStatus, OverpassUnavailable, waitForRetry } from '../osm/download'
import { containsArea, trailCellsInArea, type TrailCell } from '../osm/trailCells'
import type { TileRequest } from '../tiles/provider'
import { prefetchTile, type TilePrefetchOutcome } from '../tiles/tileService'

/** Ячеек троп на сторону одного запроса Overpass: 0,2° × 0,2°, как части района. */
const TRAIL_BLOCK = 10
/** Параллельных запросов тайлов: политика tile.openstreetmap.org — не больше двух. */
const TILE_WORKERS = 2
/** Столько сетевых сбоев подряд — слой недоступен, его загрузка прекращается. */
const LAYER_FAILURE_LIMIT = 8
/** Средний размер тайла, пока в кэше слоя мало образцов. */
const DEFAULT_TILE_BYTES: Record<TileLayer, number> = { osm: 14 * 1024, google_sat: 22 * 1024, yandex_sat: 22 * 1024 }
const MIN_SIZE_SAMPLE = 20
const MAX_ZOOM = Math.max(...Object.values(PREFETCH_MAX_ZOOM))

export interface AreaPrefetchDeps {
  fetchWays?: (bounds: string, signal: AbortSignal) => Promise<OsmWayInput[]>
  loadTile?: (request: TileRequest) => Promise<TilePrefetchOutcome>
  pause?: (signal: AbortSignal, delayMs: number) => Promise<void>
}

function describe(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

function formatCount(value: number): string {
  return value.toLocaleString('ru-RU')
}

function formatMb(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024))).toLocaleString('ru-RU')} МБ`
}

function now(): string {
  return new Date().toISOString()
}

// --- Проверка запроса --------------------------------------------------------

function parseArea(value: unknown): District {
  if (!value || typeof value !== 'object') throw new Error('Укажите границы области')
  const { minLat, minLng, maxLat, maxLng } = value as District
  const finite = [minLat, minLng, maxLat, maxLng].every(n => typeof n === 'number' && Number.isFinite(n))
  if (!finite || Math.abs(minLat) > 85 || Math.abs(maxLat) > 85 || Math.abs(minLng) > 180 || Math.abs(maxLng) > 180 ||
      minLat >= maxLat || minLng >= maxLng) {
    throw new Error('Проверьте границы области: юг и запад должны быть меньше севера и востока')
  }
  if (maxLat - minLat > PREFETCH_MAX_SPAN_DEG || maxLng - minLng > PREFETCH_MAX_SPAN_DEG) {
    throw new Error(`Выберите область до ${PREFETCH_MAX_SPAN_DEG}° по каждой стороне`)
  }
  return { minLat, minLng, maxLat, maxLng }
}

export function parseAreaPrefetchRequest(input: unknown): AreaPrefetchRequest {
  if (!input || typeof input !== 'object') throw new Error('Не задана область загрузки')
  const { area, trails, layers, minZoom, maxZoom } = input as Partial<Record<keyof AreaPrefetchRequest, unknown>>
  const checkedArea = parseArea(area)
  if (typeof trails !== 'boolean') throw new Error('Некорректный выбор загрузки троп')
  if (!Array.isArray(layers) || layers.some(layer => !TILE_LAYERS.includes(layer as TileLayer))) {
    throw new Error('Неизвестный слой подложки')
  }
  if (typeof minZoom !== 'number' || typeof maxZoom !== 'number' || !Number.isInteger(minZoom) || !Number.isInteger(maxZoom) ||
      minZoom < PREFETCH_MIN_ZOOM || maxZoom > MAX_ZOOM || minZoom > maxZoom) {
    throw new Error(`Масштаб подложек — от ${PREFETCH_MIN_ZOOM} до ${MAX_ZOOM}, начальный не больше конечного`)
  }
  const selected = TILE_LAYERS.filter(layer => layers.includes(layer))
  if (!trails && selected.length === 0) throw new Error('Выберите тропы или хотя бы одну подложку')
  return { area: checkedArea, trails, layers: selected, minZoom, maxZoom }
}

// --- Оценка ------------------------------------------------------------------

interface LayerPlan {
  layer: TileLayer
  minZoom: number
  maxZoom: number
  ranges: TileRange[]
}

function layerPlan(request: AreaPrefetchRequest, layer: TileLayer): LayerPlan {
  const def = tileLayerDef(layer)
  const minZoom = Math.max(request.minZoom, def.minZoom)
  const maxZoom = Math.min(request.maxZoom, def.maxZoom, PREFETCH_MAX_ZOOM[layer])
  return { layer, minZoom, maxZoom, ranges: tileRanges(request.area, minZoom, maxZoom, def.projection) }
}

function averageTileBytes(layer: TileLayer): number {
  const sample = tileSizeSample(layer)
  return sample.tiles >= MIN_SIZE_SAMPLE ? sample.averageBytes : DEFAULT_TILE_BYTES[layer]
}

/** Ячейки троп области, которых нет ни в снимке района, ни в кэше вне района. */
function pendingTrailCells(area: District): TrailCell[] {
  const district = getLoadedDistrict()
  return trailCellsInArea(area).filter(cell => !containsArea(district, cell.bounds) && !hasEditorCell(cell.key))
}

function buildEstimate(request: AreaPrefetchRequest): AreaPrefetchEstimate {
  const warnings: string[] = []
  const layers: LayerPrefetchEstimate[] = []
  let cachedBytes = 0
  for (const layer of request.layers) {
    const plan = layerPlan(request, layer)
    const title = tileLayerDef(layer).title
    if (request.maxZoom > plan.maxZoom) {
      warnings.push(plan.minZoom > plan.maxZoom
        ? `«${title}» заранее загружается только до масштаба ${plan.maxZoom} — слой пропущен`
        : `«${title}» заранее загружается до масштаба ${plan.maxZoom}; крупнее карта догрузится при просмотре`)
    }
    let tiles = 0
    let cached = 0
    for (const range of plan.ranges) {
      tiles += rangeSize(range)
      cached += countTilesInRange(layer, range.z, range.minX, range.maxX, range.minY, range.maxY)
    }
    const average = averageTileBytes(layer)
    cachedBytes += cached * average
    layers.push({ layer, minZoom: plan.minZoom, maxZoom: plan.maxZoom, tiles, cached, estimatedBytes: (tiles - cached) * average })
  }
  const totalTiles = layers.reduce((sum, item) => sum + item.tiles, 0)
  const downloadTiles = layers.reduce((sum, item) => sum + item.tiles - item.cached, 0)
  const estimatedBytes = layers.reduce((sum, item) => sum + item.estimatedBytes, 0)
  const cacheUsedBytes = totalTileBytes()
  const cacheLimitBytes = Math.max(0, getSettings().tileCacheLimitMb) * 1024 * 1024
  const cells = request.trails ? trailCellsInArea(request.area).length : 0
  const pending = request.trails ? pendingTrailCells(request.area).length : 0

  let blocker: string | null = null
  if (job !== null) blocker = 'Загрузка области уже идёт'
  else if (request.trails && pending > 0 && osmStatus().running) blocker = 'Идёт загрузка района OSM. Дождитесь её окончания'
  else if (totalTiles > PREFETCH_MAX_TILES) {
    blocker = `Слишком много фрагментов подложек: ${formatCount(totalTiles)}. За один раз — не больше ` +
      `${formatCount(PREFETCH_MAX_TILES)}: уменьшите область или наибольший масштаб`
  } else if (cacheLimitBytes > 0 && estimatedBytes + cachedBytes > cacheLimitBytes) {
    blocker = `Область не поместится в кэш подложек: нужно около ${formatMb(estimatedBytes + cachedBytes)} при лимите ` +
      `${formatMb(cacheLimitBytes)}. Увеличьте лимит в разделе «Кэш подложек» или уменьшите область`
  }
  if (blocker === null && cacheLimitBytes > 0 && cacheUsedBytes + estimatedBytes > cacheLimitBytes) {
    warnings.push(`Чтобы освободить место, из кэша будут удалены давно просмотренные фрагменты — около ` +
      formatMb(cacheUsedBytes + estimatedBytes - cacheLimitBytes))
  }
  return { trails: { cells, pending }, layers, totalTiles, downloadTiles, estimatedBytes, cacheUsedBytes, cacheLimitBytes, blocker, warnings }
}

export function estimateAreaPrefetch(input: unknown): AreaPrefetchEstimate {
  return buildEstimate(parseAreaPrefetchRequest(input))
}

// --- Загрузка ----------------------------------------------------------------

let job: AbortController | null = null
let status: AreaPrefetchStatus = idleStatus()

function idleStatus(): AreaPrefetchStatus {
  return {
    running: false,
    phase: 'idle',
    request: null,
    trails: { completed: 0, total: 0, ways: 0, retrying: false, error: null },
    tiles: { completed: 0, total: 0, downloaded: 0, cached: 0, missing: 0, failed: 0, bytes: 0, layer: null },
    layerErrors: [],
    error: null,
    startedAt: null,
    finishedAt: null
  }
}

export function areaPrefetchStatus(): AreaPrefetchStatus {
  // structuredClone в Node 16 (Electron 22) нет.
  return JSON.parse(JSON.stringify(status)) as AreaPrefetchStatus
}

export function isAreaPrefetchRunning(): boolean {
  return job !== null
}

export function stopAreaPrefetch(): void {
  job?.abort()
}

export function startAreaPrefetch(input: unknown, deps: AreaPrefetchDeps = {}): AreaPrefetchStatus {
  if (job !== null) throw new Error('Загрузка области уже идёт')
  const request = parseAreaPrefetchRequest(input)
  const estimate = buildEstimate(request)
  if (estimate.blocker !== null) throw new Error(estimate.blocker)
  const cells = request.trails ? pendingTrailCells(request.area) : []

  const controller = new AbortController()
  job = controller
  status = {
    ...idleStatus(),
    running: true,
    phase: cells.length > 0 ? 'trails' : 'tiles',
    request,
    trails: { completed: 0, total: cells.length, ways: 0, retrying: false, error: null },
    tiles: { ...idleStatus().tiles, total: estimate.totalTiles },
    startedAt: now()
  }
  const current = status
  void run(request, cells, controller.signal, deps, current)
    .catch(reason => { if (!controller.signal.aborted) current.error = describe(reason) })
    .finally(() => {
      current.running = false
      current.phase = controller.signal.aborted || current.error !== null ? 'stopped' : 'done'
      current.trails.retrying = false
      current.tiles.layer = null
      current.finishedAt = now()
      if (job === controller) job = null
    })
  return areaPrefetchStatus()
}

async function run(request: AreaPrefetchRequest, cells: TrailCell[], signal: AbortSignal, deps: AreaPrefetchDeps,
  state: AreaPrefetchStatus): Promise<void> {
  if (cells.length > 0) {
    try {
      await loadTrails(cells, signal, deps, state)
    } catch (reason) {
      if (signal.aborted) return
      if (reason instanceof OfflineDownloadError) throw reason
      // Без троп подложки всё равно пригодятся: продолжаем и сообщаем об ошибке.
      state.trails.error = describe(reason)
    }
  }
  if (signal.aborted) return
  state.phase = 'tiles'
  await loadTiles(request, signal, deps, state)
}

function boundsOf(cells: TrailCell[]): string {
  const south = Math.min(...cells.map(cell => cell.bounds.minLat))
  const west = Math.min(...cells.map(cell => cell.bounds.minLng))
  const north = Math.max(...cells.map(cell => cell.bounds.maxLat))
  const east = Math.max(...cells.map(cell => cell.bounds.maxLng))
  return [south, west, north, east].join(',')
}

async function loadTrails(cells: TrailCell[], signal: AbortSignal, deps: AreaPrefetchDeps, state: AreaPrefetchStatus): Promise<void> {
  const fetchWays = deps.fetchWays ?? createOverpassFetcher()
  const pause = deps.pause ?? waitForRetry
  const blocks = new Map<string, TrailCell[]>()
  for (const cell of cells) {
    const key = `${Math.floor(cell.gx / TRAIL_BLOCK)},${Math.floor(cell.gy / TRAIL_BLOCK)}`
    const block = blocks.get(key)
    if (block) block.push(cell)
    else blocks.set(key, [cell])
  }

  // Порядок повторов как у загрузки района: временный сбой — пауза и повтор,
  // перегрузка шлюза или слишком большой ответ — запрос по частям.
  async function download(part: TrailCell[]): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      let ways: OsmWayInput[]
      try {
        ways = await fetchWays(boundsOf(part), signal)
      } catch (reason) {
        signal.throwIfAborted()
        const tooLarge = reason instanceof AreaTooLarge
        if (!tooLarge && !(reason instanceof OverpassUnavailable)) throw reason
        if (!tooLarge) {
          if (attempt === 2) throw reason
          state.trails.retrying = true
          await pause(signal, 30_000 * (attempt + 1))
          state.trails.retrying = false
          signal.throwIfAborted()
        }
        if (part.length > 1 && (tooLarge || (reason as OverpassUnavailable).retryableGateway)) {
          const middle = Math.ceil(part.length / 2)
          await download(part.slice(0, middle))
          await download(part.slice(middle))
          return
        }
        if (tooLarge) throw reason
        continue
      }
      signal.throwIfAborted()
      // Пока шёл запрос, район могли обновить: его ячейки отмечать не нужно.
      const district = getLoadedDistrict()
      saveEditorCells(part.filter(cell => !containsArea(district, cell.bounds)).map(cell => cell.key), ways)
      state.trails.completed += part.length
      state.trails.ways += ways.length
      return
    }
  }

  for (const block of blocks.values()) await download(block)
}

function* tilesOf(layer: TileLayer, ranges: TileRange[]): Generator<TileRequest> {
  for (const range of ranges) {
    for (let y = range.minY; y <= range.maxY; y++) {
      for (let x = range.minX; x <= range.maxX; x++) yield { layer, z: range.z, x, y }
    }
  }
}

async function loadTiles(request: AreaPrefetchRequest, signal: AbortSignal, deps: AreaPrefetchDeps, state: AreaPrefetchStatus): Promise<void> {
  const load = deps.loadTile ?? prefetchTile
  for (const layer of request.layers) {
    if (signal.aborted) return
    const plan = layerPlan(request, layer)
    const layerTotal = plan.ranges.reduce((sum, range) => sum + rangeSize(range), 0)
    const queue = tilesOf(layer, plan.ranges)
    state.tiles.layer = layer
    let processed = 0
    let failures = 0
    let lastFailure = ''
    let unavailable = false
    let disconnected = false

    async function worker(): Promise<void> {
      while (!signal.aborted && !unavailable && !disconnected) {
        const next = queue.next()
        if (next.done) return
        let outcome: TilePrefetchOutcome
        try {
          outcome = await load(next.value)
        } catch (reason) {
          outcome = { kind: 'failed', message: describe(reason) }
        }
        if (outcome.kind === 'offline') {
          disconnected = true
          return
        }
        processed++
        state.tiles.completed++
        if (outcome.kind === 'downloaded') {
          state.tiles.downloaded++
          state.tiles.bytes += outcome.bytes
          failures = 0
        } else if (outcome.kind === 'cached') {
          state.tiles.cached++
        } else if (outcome.kind === 'missing') {
          // Сервер ответил — сеть есть, тайла у источника просто нет.
          state.tiles.missing++
          failures = 0
        } else {
          state.tiles.failed++
          lastFailure = outcome.message
          if (++failures >= LAYER_FAILURE_LIMIT && !unavailable) {
            unavailable = true
            state.layerErrors.push({ layer, message: lastFailure })
          }
        }
      }
    }

    await Promise.all(Array.from({ length: TILE_WORKERS }, () => worker()))
    if (disconnected) throw new OfflineDownloadError()
    // Непройденные тайлы остановленного слоя не входят в общий счёт.
    if (unavailable) state.tiles.total -= layerTotal - processed
  }
}
