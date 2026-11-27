import { createHash } from 'node:crypto'
import type { ArchiveTrackSnapshot } from '@shared/ipc'
import { isPosition, SEGMENT_STATES, type Position } from '@shared/model'
import { archiveEdits, moveArchiveDraft, type ArchiveEdits } from '@shared/archiveAlignment'
import type { ArchiveShift } from '@shared/archiveShift'
import { openDatabase } from './database'
import { polylineLengthM, updateSegment, updateSurface } from './repository'
import { getRouteDetails } from './routeOverview'

export function readArchiveTrack(routeId: number): ArchiveTrackSnapshot {
  const details = getRouteDetails(routeId)
  if (!details.route.isArchive) throw new Error('Для сдвига выберите архивный трек')
  const version = createHash('sha256').update(JSON.stringify(details)).digest('hex')
  return { details, version }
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

function writeArchiveEdits(current: ArchiveTrackSnapshot, edits: ArchiveEdits): ArchiveTrackSnapshot {
  if (!edits || !Array.isArray(edits.nodes) || !Array.isArray(edits.segments)) throw new Error('Некорректные изменения трека')
  if (!edits.nodes.length && !edits.segments.length) return current
  const db = openDatabase()
  const { route, nodes, segments } = current.details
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
  return readArchiveTrack(routeId)
}
