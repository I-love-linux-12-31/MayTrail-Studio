import { IpcChannel } from '@shared/ipc'
import { handleProtected } from '../auth/guard'
import { osmStatus, startOsmDownload, stopOsmDownload } from './download'
import { listOsmWaysInBounds } from '../repository'
import type { District } from '@shared/osm'
import { findSnap } from './snapping'
export { stopOsmDownload } from './download'

export function registerOsmIpc(): void {
  handleProtected(IpcChannel.OsmStatus, osmStatus)
  handleProtected(IpcChannel.OsmDownload, (_event, area) => startOsmDownload(area))
  handleProtected(IpcChannel.OsmStop, () => { stopOsmDownload(); return osmStatus() })
  handleProtected(IpcChannel.OsmLines, (_event, input) => {
    if (!input || typeof input !== 'object') throw new Error('Не задана область карты')
    const b = input as District
    if (![b.minLng,b.maxLng,b.minLat,b.maxLat].every(Number.isFinite)) throw new Error('Некорректные границы карты')
    return listOsmWaysInBounds(b).map(way => way.geometry)
  })
  handleProtected(IpcChannel.OsmSearch, (_event, id) => {
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) throw new Error('Не выбран участок')
    return findSnap(id)
  })
}
