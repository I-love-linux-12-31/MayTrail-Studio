import { createHash } from 'node:crypto'
import type { ArchiveTrackSnapshot } from '@shared/ipc'
import { isPosition, type Position } from '@shared/model'
import { openDatabase } from './database'
import { polylineLengthM, updateSegment, updateSurface } from './repository'
import { getRouteDetails } from './routeOverview'

export function readArchiveTrack(routeId: number): ArchiveTrackSnapshot {
  const details = getRouteDetails(routeId)
  if (!details.route.isArchive) throw new Error('Для сдвига выберите архивный трек')
  const version = createHash('sha256').update(JSON.stringify(details)).digest('hex')
  return { details, version }
}

export function shiftArchiveTrack(routeId: number, version: unknown, offset: unknown): ArchiveTrackSnapshot {
  if (!Array.isArray(offset) || offset.length !== 2 || !offset.every(Number.isFinite)) {
    throw new Error('Некорректный сдвиг трека')
  }
  const delta = offset as Position
  function shift(point: Position): Position {
    const moved: Position = [point[0] + delta[0], point[1] + delta[1]]
    if (!isPosition(moved)) throw new Error('Часть трека выходит за границы карты')
    return moved
  }
  const db = openDatabase()
  return db.transaction(() => {
    const current = readArchiveTrack(routeId)
    if (current.version !== version) throw new Error('Трек изменился. Откройте сравнение заново.')
    if (!delta[0] && !delta[1]) return current
    const move = db.prepare('UPDATE node SET lng = ?, lat = ? WHERE id = ?')
    for (const node of current.details.nodes) move.run(...shift([node.lng, node.lat]), node.id)
    for (const segment of current.details.segments) {
      const coordinates = segment.geometry.coordinates.map(shift)
      const lengthM = polylineLengthM(coordinates)
      updateSegment(segment.id, {
        geometry: { type: 'LineString', coordinates }, lengthM,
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
