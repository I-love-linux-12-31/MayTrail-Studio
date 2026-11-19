import { createHash } from 'node:crypto'
import type { ArchiveTrackSnapshot } from '@shared/ipc'
import { isPosition, type Position } from '@shared/model'
import { archiveShiftGeometry, type ArchiveShift } from '@shared/archiveShift'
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
    const { nodeOffsets, geometries } = archiveShiftGeometry(current.details, shifts)
    if (!geometries.size && !nodeOffsets.size) return current
    const move = db.prepare('UPDATE node SET lng = ?, lat = ? WHERE id = ?')
    for (const node of current.details.nodes) {
      const delta = nodeOffsets.get(node.id)
      if (!delta) continue
      const point: Position = [node.lng + delta[0], node.lat + delta[1]]
      if (!isPosition(point)) throw new Error('Часть трека выходит за границы карты')
      move.run(...point, node.id)
    }
    for (const segment of current.details.segments) {
      const geometry = geometries.get(segment.id)
      if (!geometry) continue
      if (!geometry.coordinates.every(isPosition)) throw new Error('Часть трека выходит за границы карты')
      const lengthM = polylineLengthM(geometry.coordinates)
      updateSegment(segment.id, {
        geometry, lengthM,
        state: segment.state === 'snapped' ? 'snap_outdated' : segment.state
      })
      if (segment.lengthM > 0) {
        const ratio = lengthM / segment.lengthM
        for (const surface of segment.surfaces) {
          updateSurface(surface.id, { fromM: surface.fromM * ratio, toM: surface.toM * ratio })
        }
      }
    }
    db.prepare("UPDATE route SET updated_at = datetime('now') WHERE id = ?").run(routeId)
    return readArchiveTrack(routeId)
  })()
}
