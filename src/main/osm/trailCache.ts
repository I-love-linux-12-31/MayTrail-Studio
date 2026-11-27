// Управление локальным кэшем троп для привязки (ФТ-06, ФТ-13): состав кэша и
// очистка. Снимок района загружается в настройках (download.ts), дороги вне
// района — при привязке участка (segmentRoads.ts) и заблаговременной
// загрузкой области (offline/areaPrefetch.ts).

import type { TrailCacheScope, TrailCacheStats } from '@shared/offline'
import { clearAllOsmWays, clearOutsideOsmWays, getLoadedDistrict, getOsmCacheCounts, getOsmMeta } from '../repository'
import { isAreaPrefetchRunning } from '../offline/areaPrefetch'
import { osmStatus } from './download'
import { cachedCellsArea } from './trailCells'

function isBusy(): boolean {
  return osmStatus().running || isAreaPrefetchRunning()
}

export function trailCacheStats(): TrailCacheStats {
  const counts = getOsmCacheCounts()
  const { cells, areaKm2 } = cachedCellsArea(counts.cells)
  return {
    district: { ways: counts.districtWays, bounds: getLoadedDistrict(), updatedAt: getOsmMeta().updatedAt },
    outside: { ways: counts.outsideWays, cells, areaKm2 },
    totalWays: counts.totalWays,
    bytes: counts.bytes,
    pendingParts: counts.pendingParts,
    pendingBytes: counts.pendingBytes,
    busy: isBusy()
  }
}

/**
 * outside — дороги, подгруженные вне района: следующая привязка там запросит
 * их заново. all — ещё и снимок района с незавершённой загрузкой. Привязанные
 * участки не меняются: их геометрия и покрытие хранятся в самих участках.
 */
export function clearTrailCache(scope: unknown): TrailCacheStats {
  if (scope !== 'outside' && scope !== 'all') throw new Error('Неизвестный вид очистки кэша троп')
  if (osmStatus().running) throw new Error('Идёт загрузка района OSM. Остановите её перед очисткой')
  if (isAreaPrefetchRunning()) throw new Error('Идёт загрузка области. Остановите её перед очисткой')
  if ((scope as TrailCacheScope) === 'all') clearAllOsmWays()
  else clearOutsideOsmWays()
  return trailCacheStats()
}
