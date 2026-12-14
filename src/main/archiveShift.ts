import { createHash } from 'node:crypto'
import type { ArchiveTrackSnapshot } from '@shared/ipc'
import { isPosition, SEGMENT_STATES, type Position } from '@shared/model'
import { archiveEdits, moveArchiveDraft, type ArchiveEdits } from '@shared/archiveAlignment'
import type { ArchiveShift } from '@shared/archiveShift'
import { isSegmentEdgeIndex } from '@shared/vertexEditing'
import { openDatabase } from './database'
import { getSegment, polylineLengthM, setRouteAligned, updateSegment, updateSurface } from './repository'
import { getRouteDetails } from './routeOverview'
import { splitSegment } from './routeTopology'
import { resizeSurfaceIntervals } from './surfaceEditing'
import { confirmVariantEdit } from './variantEdit'

function readSnapshot(routeId: number): ArchiveTrackSnapshot {
  const details = getRouteDetails(routeId)
  const version = createHash('sha256').update(JSON.stringify(details)).digest('hex')
  return { details, version }
}

export function readArchiveTrack(routeId: number): ArchiveTrackSnapshot {
  const snapshot = readSnapshot(routeId)
  if (!snapshot.details.route.isArchive) throw new Error('Для сдвига выберите архивный трек')
  return snapshot
}

/** Рабочий маршрут, который правится в сравнении вместо архивного трека. */
export function readWorkingRoute(routeId: number): ArchiveTrackSnapshot {
  const snapshot = readSnapshot(routeId)
  if (snapshot.details.route.isArchive) throw new Error('Выберите маршрут в работе')
  return snapshot
}

function readShifts(value: unknown): ArchiveShift[] {
  const pair = (v: unknown): v is Position => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite)
  if (pair(value)) return [{ segmentId: null, offset: value }]
  if (!Array.isArray(value)) throw new Error('Некорректный сдвиг трека')
  const seen = new Set<number | null>()
  for (const item of value) {
    if (!item || !pair(item.offset) || (item.segmentId !== null && !Number.isSafeInteger(item.segmentId)) ||
        seen.has(item.segmentId)) throw new Error('Некорректный сдвиг участка')
    seen.add(item.segmentId)
  }
  return value
}

export function shiftArchiveTrack(routeId: number, version: unknown, offset: unknown): ArchiveTrackSnapshot {
  const shifts = readShifts(offset)
  const db = openDatabase()
  return db.transaction(() => {
    const current = readArchiveTrack(routeId)
    if (current.version !== version) throw new Error('Трек изменился. Откройте сравнение заново.')
    const ids = new Set(current.details.segments.map(s => s.id))
    if (shifts.some(s => s.segmentId !== null && !ids.has(s.segmentId))) throw new Error('Участок отсутствует в треке')
    const next = moveArchiveDraft(current.details, shifts)
    return writeArchiveEdits(current, archiveEdits(next, current.details))
  })()
}

export function saveArchiveEdits(routeId: number, version: unknown, edits: unknown): ArchiveTrackSnapshot {
  return openDatabase().transaction(() => {
    const current = readArchiveTrack(routeId)
    if (current.version !== version) throw new Error('Трек изменился. Откройте сравнение заново.')
    return writeArchiveEdits(current, edits as ArchiveEdits)
  })()
}

/**
 * Правки рабочего маршрута из сравнения: архивный трек там служит ориентиром.
 * Утверждённый вариант переходит в черновик только с согласия (confirmedVariantId),
 * как и в редакторе.
 */
export function saveRouteEdits(routeId: number, version: unknown, edits: unknown, confirmedVariantId: unknown): ArchiveTrackSnapshot {
  return openDatabase().transaction(() => {
    const current = readWorkingRoute(routeId)
    if (current.version !== version) throw new Error('Маршрут изменился. Откройте сравнение заново.')
    return writeArchiveEdits(current, edits as ArchiveEdits, confirmedVariantId)
  })()
}

/**
 * Инструмент «Разделить» в сравнении: участок архивного трека или рабочего
 * маршрута делится в выбранной точке, чтобы его части сдвигались отдельно
 * (ФТ-10). Линия не меняется, появляются узел и второй участок; записывается
 * сразу, поэтому черновик сравнения перед этим должен быть сохранён.
 */
export function splitCompareSegment(routeId: number, request: Record<string, unknown>): ArchiveTrackSnapshot {
  return openDatabase().transaction(() => {
    const current = readSnapshot(routeId)
    const { route, variants } = current.details
    if (current.version !== request.version) {
      throw new Error(route.isArchive ? 'Трек изменился. Откройте сравнение заново.' : 'Маршрут изменился. Откройте сравнение заново.')
    }
    const segment = typeof request.segmentId === 'number' ? getSegment(request.segmentId) : undefined
    if (!segment || segment.routeId !== routeId) throw new Error('Участок отсутствует в треке')
    const points = segment.geometry.coordinates
    if (JSON.stringify(points) !== JSON.stringify(request.expected)) throw new Error('Линия участка уже изменилась. Откройте сравнение заново.')
    if (!isSegmentEdgeIndex(request.index, points.length)) throw new Error('Выберите точку на линии участка')
    if (!isPosition(request.point)) throw new Error('Некорректная точка разделения')
    const owners = variants.filter(v => v.segmentIds.includes(segment.id))
    // У рабочего маршрута разделение — такая же правка, как в редакторе.
    if (!route.isArchive) confirmVariantEdit(owners, request.confirmedVariantId)
    splitSegment(segment, owners, request.index, request.point)
    openDatabase().prepare("UPDATE route SET updated_at = datetime('now') WHERE id = ?").run(routeId)
    return readSnapshot(routeId)
  })()
}

function writeArchiveEdits(current: ArchiveTrackSnapshot, edits: ArchiveEdits, confirmedVariantId?: unknown): ArchiveTrackSnapshot {
  if (!edits || !Array.isArray(edits.nodes) || !Array.isArray(edits.segments)) throw new Error('Некорректные изменения трека')
  if (!edits.nodes.length && !edits.segments.length) return current
  const db = openDatabase()
  const { route, nodes, segments, variants } = current.details
  if (!route.isArchive) {
    const ids = new Set(edits.segments.map(s => s?.id))
    confirmVariantEdit(variants.filter(v => v.segmentIds.some(id => ids.has(id))), confirmedVariantId)
  }
  const routeId = route.id
  const nodePositions = new Map(nodes.map(n => [n.id, [n.lng, n.lat] as Position]))
  const moved = new Set<number>()
  const move = db.prepare('UPDATE node SET lng = ?, lat = ? WHERE id = ?')
  for (const n of edits.nodes) {
    const point: Position = [n.lng, n.lat]
    if (!nodePositions.has(n.id) || moved.has(n.id)) throw new Error('Некорректный узел')
    if (!isPosition(point)) throw new Error('Часть трека выходит за границы карты')
    moved.add(n.id)
    nodePositions.set(n.id, point)
    move.run(...point, n.id)
  }
  const patches = new Map(edits.segments.map(s => [s.id, s]))
  if (patches.size !== edits.segments.length) throw new Error('Повтор участка')
  // Трек выровнен, если сохранение сдвинуло узлы или изменило линию участка;
  // одна лишь пометка «не сопоставлен» выравниванием не считается.
  let reshaped = moved.size > 0
  for (const segment of segments) {
    const patch = patches.get(segment.id)
    if (!patch && !moved.has(segment.startNodeId) && !moved.has(segment.endNodeId)) continue
    const { geometry, state, osmWayId } = patch ?? segment
    if (geometry?.type !== 'LineString' || !Array.isArray(geometry.coordinates) || geometry.coordinates.length < 2 ||
        !geometry.coordinates.every(isPosition)) throw new Error('Часть трека выходит за границы карты')
    const points = geometry.coordinates
    const same = (p: Position, n: number) => p.every((v, i) => v === nodePositions.get(n)?.[i])
    if (!same(points[0], segment.startNodeId) || !same(points[points.length - 1], segment.endNodeId)) throw new Error('Концы участка должны совпадать с узлами')
    if (!patch) continue
    if (!SEGMENT_STATES.includes(state) || (osmWayId !== null && typeof osmWayId !== 'string')) throw new Error('Некорректная привязка')
    if (state === 'snapped' && osmWayId && (route.doNotSnap || segment.doNotSnap) &&
        (segment.state !== state || segment.osmWayId !== osmWayId)) throw new Error('Привязка к OSM отключена')
    const lengthM = polylineLengthM(points)
    if (!route.isArchive) {
      // В сравнении рабочий участок меняет только линию: привязку к тропе со
      // своим покрытием даёт редактор, а «не сопоставлен» бывает лишь у архива.
      const moved = JSON.stringify(points) !== JSON.stringify(segment.geometry.coordinates)
      const claimsSnap = state === 'snapped' && (segment.state !== 'snapped' || moved || osmWayId !== segment.osmWayId)
      const marksUnmatched = state === 'not_matched' && segment.state !== 'not_matched'
      if (claimsSnap || marksUnmatched || (osmWayId !== null && osmWayId !== segment.osmWayId)) {
        throw new Error('Привязка к тропам рабочего маршрута меняется в редакторе')
      }
      if (!lengthM) throw new Error('Длина участка должна быть больше нуля')
      updateSegment(segment.id, { geometry, lengthM, state, osmWayId,
        osmWayParts: state === 'snap_outdated' && osmWayId === segment.osmWayId ? segment.osmWayParts : undefined })
      const discardOsm = osmWayId === null || (segment.doNotSnap && state === 'snap_outdated')
      resizeSurfaceIntervals(segment.surfaces, segment.lengthM, lengthM, discardOsm ? 'discard' : 'keep')
      patches.delete(segment.id)
      continue
    }
    if (JSON.stringify(points) !== JSON.stringify(segment.geometry.coordinates)) reshaped = true
    updateSegment(segment.id, { geometry, lengthM, state, osmWayId,
      osmWayParts: state === 'snap_outdated' && osmWayId === segment.osmWayId ? segment.osmWayParts : undefined })
    if (segment.lengthM > 0 && lengthM !== segment.lengthM) {
      const ratio = lengthM / segment.lengthM
      for (const surface of segment.surfaces) {
        updateSurface(surface.id, { fromM: surface.fromM * ratio, toM: surface.toM * ratio })
      }
    }
    patches.delete(segment.id)
  }
  if (patches.size) throw new Error('Участок отсутствует в треке')
  db.prepare("UPDATE route SET updated_at = datetime('now') WHERE id = ?").run(routeId)
  if (route.isArchive && reshaped) setRouteAligned(routeId, true)
  return readSnapshot(routeId)
}
