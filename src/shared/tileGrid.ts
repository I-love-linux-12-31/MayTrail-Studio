// Номера тайлов для прямоугольника карты (ФТ-15, заблаговременная загрузка).
// Модуль не импортирует ни electron, ни node: его собирают все три части.
//
// Формулы совпадают с проекциями Leaflet: сферический Меркатор (EPSG:3857) у
// OSM и Google и эллипсоидальный (EPSG:3395) у Яндекса — иначе заранее
// загруженные номера тайлов разошлись бы с теми, что запросит карта.

import type { TileProjection } from './model'
import type { District } from './osm'

/** Эксцентриситет WGS 84 — как в L.Projection.Mercator (R и R_MINOR). */
const ECCENTRICITY = Math.sqrt(1 - (6356752.314245179 / 6378137) ** 2)

/** Широта, за которой у проекции нет тайлов. */
const MAX_LATITUDE: Record<TileProjection, number> = { 'EPSG:3857': 85.0511287798, 'EPSG:3395': 85.0840591556 }

export interface TileRange {
  z: number
  minX: number
  maxX: number
  /** Северный край — меньший номер ряда. */
  minY: number
  maxY: number
}

function clampIndex(value: number, z: number): number {
  return Math.min(2 ** z - 1, Math.max(0, Math.floor(value)))
}

export function lngToTileX(lng: number, z: number): number {
  return clampIndex(((lng + 180) / 360) * 2 ** z, z)
}

export function latToTileY(lat: number, z: number, projection: TileProjection): number {
  const limit = MAX_LATITUDE[projection]
  const phi = (Math.max(-limit, Math.min(limit, lat)) * Math.PI) / 180
  let mercator = Math.log(Math.tan(Math.PI / 4 + phi / 2))
  if (projection === 'EPSG:3395') {
    const con = ECCENTRICITY * Math.sin(phi)
    mercator += (ECCENTRICITY / 2) * Math.log((1 - con) / (1 + con))
  }
  return clampIndex(((1 - mercator / Math.PI) / 2) * 2 ** z, z)
}

/** Тайлы одного масштаба, покрывающие прямоугольник. */
export function tileRange(area: District, z: number, projection: TileProjection): TileRange {
  return {
    z,
    minX: lngToTileX(area.minLng, z),
    maxX: lngToTileX(area.maxLng, z),
    minY: latToTileY(area.maxLat, z, projection),
    maxY: latToTileY(area.minLat, z, projection)
  }
}

export function rangeSize(range: TileRange): number {
  return (range.maxX - range.minX + 1) * (range.maxY - range.minY + 1)
}

/** Диапазоны масштабов minZoom…maxZoom; пусто, если minZoom > maxZoom. */
export function tileRanges(area: District, minZoom: number, maxZoom: number, projection: TileProjection): TileRange[] {
  const ranges: TileRange[] = []
  for (let z = minZoom; z <= maxZoom; z++) ranges.push(tileRange(area, z, projection))
  return ranges
}
