import { isPosition } from '@shared/model'
import type { OsmWayInput } from '../repository'
import { createOverpassFetcher, OverpassUnavailable, requestBody, surfaceOf } from './download'

function postpassUrl(bounds: string): string {
  const values = bounds.split(',').map(Number)
  const [south, west, north, east] = values
  if (values.length !== 4 || !isPosition([west, south]) || !isPosition([east, north]) || south >= north || west >= east) {
    throw new Error('Некорректные границы поиска троп')
  }
  const query = [
    'SELECT osm_id, tags, geom FROM postpass_line',
    "WHERE osm_type='W' AND tags ? 'highway' AND (tags->>'area') IS DISTINCT FROM 'yes'",
    `AND geom && ST_MakeEnvelope(${west},${south},${east},${north},4326)`
  ].join(' ')
  return 'https://postpass.geofabrik.de/api/0.2/interpreter?' + new URLSearchParams({ q: query })
}

interface RoadFeature {
  properties: { osm_id: number; tags: Record<string, string> }
  geometry: { type: string; coordinates: unknown[] }
}

function postpassWays(body: string): OsmWayInput[] {
  const data = JSON.parse(body)
  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features) || data.error) {
    throw new Error('Неполный ответ Postpass')
  }
  return data.features.map(({ properties, geometry }: RoadFeature) => {
    const coordinates = geometry.type === 'MultiLineString' && geometry.coordinates.length === 1
      ? geometry.coordinates[0] : geometry.type === 'LineString' ? geometry.coordinates : null
    if (!Number.isSafeInteger(properties.osm_id) || !properties.tags?.highway ||
        !Array.isArray(coordinates) || coordinates.length < 2 || !coordinates.every(isPosition)) {
      throw new Error('Некорректная дорога в ответе Postpass')
    }
    return { osmId: String(properties.osm_id), tags: properties.tags, surface: surfaceOf(properties.tags),
      geometry: { type: 'LineString', coordinates } }
  })
}

/** Последовательные запросы только для недостающих областей текущего участка. */
export function createEditorRoadFetcher(read = requestBody) {
  const overpass = createOverpassFetcher(read, 'editor')
  let postpassFailure: string | undefined
  return async (bounds: string, signal: AbortSignal): Promise<OsmWayInput[]> => {
    signal.throwIfAborted()
    if (!postpassFailure) {
      const url = postpassUrl(bounds)
      try {
        return postpassWays(await read(url, signal, 8000))
      } catch (reason) {
        signal.throwIfAborted()
        postpassFailure = reason instanceof Error ? reason.message : String(reason)
      }
    }
    try {
      return await overpass(bounds, signal)
    } catch (reason) {
      if (!(reason instanceof OverpassUnavailable)) throw reason
      throw new OverpassUnavailable(`Postpass: ${postpassFailure}. ${reason.message}`, reason.retryableGateway)
    }
  }
}
