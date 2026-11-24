// Сетка кэша троп вне района (таблица osm_editor_cell). Ключ «gx,gy» —
// ячейка 1/50°: вся её территория сохранена. Ключ «fine:x,y» — мелкая ячейка
// 1/400° коридора участка (segmentRoads.ts). Ключи постоянны: по ним и
// привязка, и заблаговременная загрузка понимают, что уже загружено.

import { TRAIL_CELLS_PER_DEGREE } from '@shared/offline'
import type { District } from '@shared/osm'

export const CELLS_PER_GROUP = 8
export const FINE_CELLS_PER_DEGREE = TRAIL_CELLS_PER_DEGREE * CELLS_PER_GROUP

const KM_PER_DEGREE = 111.195
/** Граница области, попавшая точно на линию сетки, не захватывает соседнюю ячейку. */
const EDGE = 1e-9

export interface TrailCell {
  key: string
  gx: number
  gy: number
  bounds: District
}

export function trailCell(gx: number, gy: number): TrailCell {
  const n = TRAIL_CELLS_PER_DEGREE
  return { key: `${gx},${gy}`, gx, gy, bounds: { minLng: gx / n, maxLng: (gx + 1) / n, minLat: gy / n, maxLat: (gy + 1) / n } }
}

/** Ячейки, пересекающие область, с юга на север и с запада на восток. */
export function trailCellsInArea(area: District): TrailCell[] {
  const n = TRAIL_CELLS_PER_DEGREE
  const minX = Math.floor(area.minLng * n + EDGE), maxX = Math.max(minX, Math.ceil(area.maxLng * n - EDGE) - 1)
  const minY = Math.floor(area.minLat * n + EDGE), maxY = Math.max(minY, Math.ceil(area.maxLat * n - EDGE) - 1)
  const cells: TrailCell[] = []
  for (let gy = minY; gy <= maxY; gy++) {
    for (let gx = minX; gx <= maxX; gx++) cells.push(trailCell(gx, gy))
  }
  return cells
}

export function containsArea(outer: District | null, inner: District): boolean {
  return !!outer && outer.minLat <= inner.minLat && outer.minLng <= inner.minLng &&
    outer.maxLat >= inner.maxLat && outer.maxLng >= inner.maxLng
}

function cellAreaKm2(perDegree: number, y: number): number {
  const side = KM_PER_DEGREE / perDegree
  return side * side * Math.cos(((y + 0.5) / perDegree) * Math.PI / 180)
}

/** Число ячеек и их площадь; мелкие ячейки внутри сохранённой крупной не считаются дважды. */
export function cachedCellsArea(keys: readonly string[]): { cells: number; areaKm2: number } {
  const groups = new Set<string>()
  const fine: [number, number][] = []
  for (const key of keys) {
    const fineMatch = /^fine:(-?\d+),(-?\d+)$/.exec(key)
    if (fineMatch) fine.push([Number(fineMatch[1]), Number(fineMatch[2])])
    else if (/^-?\d+,-?\d+$/.test(key)) groups.add(key)
  }
  let cells = 0
  let areaKm2 = 0
  for (const key of groups) {
    cells++
    areaKm2 += cellAreaKm2(TRAIL_CELLS_PER_DEGREE, Number(key.split(',')[1]))
  }
  for (const [x, y] of fine) {
    if (groups.has(`${Math.floor(x / CELLS_PER_GROUP)},${Math.floor(y / CELLS_PER_GROUP)}`)) continue
    cells++
    areaKm2 += cellAreaKm2(FINE_CELLS_PER_DEGREE, y)
  }
  return { cells, areaKm2 }
}
