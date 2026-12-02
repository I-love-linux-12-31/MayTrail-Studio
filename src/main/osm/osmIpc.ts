import { net } from 'electron'
import { IpcChannel } from '@shared/ipc'
import { handleProtected } from '../auth/guard'
import { osmStatus, startOsmDownload, stopOsmDownload } from './download'
import { listOsmWaysInBounds } from '../repository'
import type { District, OsmMapLines } from '@shared/osm'
import { searchSegmentRoads } from './segmentRoads'
import { searchArchiveSegment } from '../archiveMatch'
import type { ArchiveSearch } from '@shared/archiveAlignment'
import type { SnapProgress } from '@shared/osm'
import { assertUnlocked } from '../auth/session'
import { clearTrailCache, trailCacheStats } from './trailCache'
export { stopOsmDownload } from './download'

const trailHighways = new Set(['path', 'footway', 'track', 'steps', 'bridleway'])

export function registerOsmIpc(): void {
  handleProtected(IpcChannel.OsmStatus, osmStatus)
  handleProtected(IpcChannel.OsmDownload, (_event, area) => {
    if (!net.isOnline()) throw new Error('Для обновления OpenStreetMap нужен интернет')
    return startOsmDownload(area)
  })
  handleProtected(IpcChannel.OsmStop, () => { stopOsmDownload(); return osmStatus() })
  handleProtected(IpcChannel.OsmCacheStats, trailCacheStats)
  handleProtected(IpcChannel.OsmCacheClear, (_event, scope) => clearTrailCache(scope))
  handleProtected(IpcChannel.OsmLines, (_event, input) => {
    if (!input || typeof input !== 'object') throw new Error('Не задана область карты')
    const b = input as District
    if (![b.minLng,b.maxLng,b.minLat,b.maxLat].every(Number.isFinite)) throw new Error('Некорректные границы карты')
    const lines: OsmMapLines = { roads: [], trails: [] }
    for (const way of listOsmWaysInBounds(b)) {
      const group = trailHighways.has(way.tags.highway) ? lines.trails : lines.roads
      group.push({ osmId: way.osmId, coordinates: way.geometry.coordinates })
    }
    return lines
  })
  const searches = new Map<number, { token: unknown; controller: AbortController }>()
  handleProtected(IpcChannel.OsmSearchCancel, ({ sender }, token) => {
    const search = searches.get(sender.id)
    if (search && search.token === token) search.controller.abort()
  })
  handleProtected(IpcChannel.OsmSearch, async ({ sender }, id, token, mode) => {
    if (mode !== 'archive' && (typeof id !== 'number' || !Number.isSafeInteger(id))) throw new Error('Не выбран участок')
    const senderId = sender.id
    searches.get(senderId)?.controller.abort()
    const controller = new AbortController()
    const stop = () => controller.abort()
    searches.set(senderId, { controller, token })
    sender.once('destroyed', stop)
    try {
      const progress = (status: SnapProgress) => {
        assertUnlocked()
        if (token) sender.send(IpcChannel.OsmSearchProgress, token, status)
      }
      if (mode === 'archive') {
        const matches = await searchArchiveSegment(id as ArchiveSearch, controller.signal, progress)
        assertUnlocked()
        return matches
      }
      const choices = await searchSegmentRoads(id as number, controller.signal, progress)
      assertUnlocked()
      return choices
    } finally {
      sender.removeListener('destroyed', stop)
      if (searches.get(senderId)?.controller === controller) searches.delete(senderId)
    }
  })
}
