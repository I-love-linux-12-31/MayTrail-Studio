import { net } from 'electron'
import { OfflineDownloadError } from '../offline/connection'
import type { Position } from '@shared/model'
import type { District, SnapCandidate, SnapProgress } from '@shared/osm'
import { getLoadedDistrict, getSettings, hasEditorCell, saveEditorCells } from '../repository'
import { OverpassUnavailable, waitForRetry } from './download'
import { createEditorRoadFetcher } from './editorRoadFetcher'
import { findSnap, getSnapSegment } from './snapping'
import { CELLS_PER_GROUP, FINE_CELLS_PER_DEGREE as CELLS_PER_DEGREE } from './trailCells'

// Ключи сетки постоянны: у соседних участков могут быть общие загруженные ячейки.
const METERS_PER_DEGREE = 111195

function contains(outer: District | null, inner: District) {
  return outer && outer.minLat <= inner.minLat && outer.minLng <= inner.minLng &&
    outer.maxLat >= inner.maxLat && outer.maxLng >= inner.maxLng
}

function padded(a: Position, b: Position, meters: number): District {
  const lat = meters / METERS_PER_DEGREE
  const maxLatitude = Math.max(Math.abs(a[1]), Math.abs(b[1]))
  const lng = Math.min(180, lat / Math.max(0.00001, Math.cos(maxLatitude * Math.PI / 180)))
  return { minLng: Math.max(-180, Math.min(a[0], b[0]) - lng), maxLng: Math.min(180, Math.max(a[0], b[0]) + lng),
    minLat: Math.max(-90, Math.min(a[1], b[1]) - lat), maxLat: Math.min(90, Math.max(a[1], b[1]) + lat) }
}

export function segmentCells(points: Position[], tolerance: number, district: District | null) {
  const cells = new Map<string, { bounds: District; group: string }>()
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    if (contains(district, padded(a, b, tolerance))) continue
    const dx = b[0] - a[0], dy = b[1] - a[1]
    // Обходим узкую полосу даже у длинной диагонали или извилистой линии.
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * CELLS_PER_DEGREE * 2))
    let previous = a
    for (let j = 1; j <= steps; j++) {
      const point: Position = [a[0] + dx * j / steps, a[1] + dy * j / steps]
      const bounds = padded(previous, point, tolerance)
      previous = point
      if (contains(district, bounds)) continue
      const east = Math.min(180 * CELLS_PER_DEGREE - 1, Math.floor(bounds.maxLng * CELLS_PER_DEGREE))
      const north = Math.min(90 * CELLS_PER_DEGREE - 1, Math.floor(bounds.maxLat * CELLS_PER_DEGREE))
      for (let x = Math.floor(bounds.minLng * CELLS_PER_DEGREE); x <= east; x++) {
        for (let y = Math.floor(bounds.minLat * CELLS_PER_DEGREE); y <= north; y++) {
          const key = `fine:${x},${y}`
          if (cells.has(key)) continue
          const cell = { minLng: x / CELLS_PER_DEGREE, maxLng: (x + 1) / CELLS_PER_DEGREE,
            minLat: y / CELLS_PER_DEGREE, maxLat: (y + 1) / CELLS_PER_DEGREE }
          if (!contains(district, cell)) {
            const group = Math.floor(x / CELLS_PER_GROUP) + ',' + Math.floor(y / CELLS_PER_GROUP)
            cells.set(key, { bounds: cell, group })
          }
        }
      }
    }
  }
  return cells
}

// Один запрос на соседние мелкие ячейки. Старый ключ группы по-прежнему
// означает, что вся её территория уже сохранена.
function pendingAreas(cells: ReturnType<typeof segmentCells>) {
  const groups = new Map<string, { keys: string[]; bounds: District }>()
  const covered = new Set<string>()
  for (const [key, { group, bounds }] of cells) {
    if (covered.has(group)) continue
    const area = groups.get(group)
    if (!area && hasEditorCell(group)) {
      covered.add(group)
      continue
    }
    if (hasEditorCell(key)) continue
    if (!area) {
      groups.set(group, { keys: [key], bounds: { ...bounds } })
      continue
    }
    area.keys.push(key)
    area.bounds.minLat = Math.min(area.bounds.minLat, bounds.minLat)
    area.bounds.minLng = Math.min(area.bounds.minLng, bounds.minLng)
    area.bounds.maxLat = Math.max(area.bounds.maxLat, bounds.maxLat)
    area.bounds.maxLng = Math.max(area.bounds.maxLng, bounds.maxLng)
  }
  const areas = [...groups.values()]
  if (areas.length < 2) return areas
  // Короткая линия может пересечь старую границу сетки. Её окрестность
  // всё равно помещается в один запрос.
  const bounds = { ...areas[0].bounds }
  for (const area of areas.slice(1)) {
    bounds.minLat = Math.min(bounds.minLat, area.bounds.minLat)
    bounds.minLng = Math.min(bounds.minLng, area.bounds.minLng)
    bounds.maxLat = Math.max(bounds.maxLat, area.bounds.maxLat)
    bounds.maxLng = Math.max(bounds.maxLng, area.bounds.maxLng)
  }
  const span = CELLS_PER_GROUP / CELLS_PER_DEGREE
  return bounds.maxLat - bounds.minLat <= span && bounds.maxLng - bounds.minLng <= span
    ? [{ bounds, keys: areas.flatMap(area => area.keys) }] : areas
}

export async function searchSegmentRoads(id: number, signal: AbortSignal,
  progress: (status: SnapProgress) => void, fetchWays = createEditorRoadFetcher(), pause = waitForRetry): Promise<SnapCandidate[]> {
  const segment = getSnapSegment(id)
  const tolerance = getSettings().snapToleranceM
  await loadRoadCorridor(segment.geometry.coordinates, tolerance, signal, progress, fetchWays, pause)
  if (JSON.stringify(segment.geometry) !== JSON.stringify(getSnapSegment(id).geometry) || tolerance !== getSettings().snapToleranceM) {
    throw new Error('Участок или допуск изменился. Повторите поиск.')
  }
  return findSnap(id)
}

export async function loadRoadCorridor(points: Position[], tolerance: number, signal: AbortSignal,
  progress: (status: SnapProgress) => void, fetchWays = createEditorRoadFetcher(), pause = waitForRetry): Promise<void> {
  signal.throwIfAborted()
  // Без сети поиск продолжится по уже загруженным дорогам, в том числе в неполном районе.
  if (!net.isOnline()) return
  const district = getLoadedDistrict()
  const districtChanged = () => JSON.stringify(district) !== JSON.stringify(getLoadedDistrict())
  const cells = segmentCells(points, tolerance, district)
  const pending = pendingAreas(cells)
  for (const [completed, { keys, bounds: cell }] of pending.entries()) {
    signal.throwIfAborted()
    if (districtChanged()) break
    progress({ completed, total: pending.length })
    const bounds = [cell.minLat, cell.minLng, cell.maxLat, cell.maxLng].join(',')
    for (let attempt = 0; attempt < 2; attempt++) {
      const started = performance.now()
      let ways
      try {
        ways = await fetchWays(bounds, signal)
      } catch (reason) {
        signal.throwIfAborted()
        if (reason instanceof OfflineDownloadError || !net.isOnline()) return
        if (districtChanged()) break
        if (attempt > 0 || !(reason instanceof OverpassUnavailable) || !reason.retryableGateway || performance.now() - started >= 4000) throw reason
        progress({ completed, total: pending.length, retrying: true })
        await pause(signal, 1500)
        signal.throwIfAborted()
        if (districtChanged()) break
        continue
      }
      signal.throwIfAborted()
      if (!contains(getLoadedDistrict(), cell)) saveEditorCells(keys, ways)
      break
    }
  }
  signal.throwIfAborted()
  if (pending.length && districtChanged()) await loadRoadCorridor(points, tolerance, signal, progress, fetchWays, pause)
}
