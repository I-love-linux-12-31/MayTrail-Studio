import type { RouteDetails } from './ipc'
import type { LineString, Node, Segment } from './model'
import type { SnapCandidate } from './osm'
import { archiveShiftGeometry, type ArchiveShift } from './archiveShift'
import { polylineLengthM } from './distance'

export interface ArchiveSearch {
  routeId: number
  segmentId: number
  geometry: LineString
  tolerance: number
  /** null — поиск по OSM; число — год архива. */
  year: number | null
}

export interface ArchiveCandidate extends Pick<SnapCandidate, 'deviationM' | 'lengthM' | 'partial' | 'points' | 'fromM' | 'toM'> {
  key: string
  name: string
  reference: LineString
  osmId: string | null
}

export interface ArchiveEdits {
  nodes: Pick<Node, 'id' | 'lng' | 'lat'>[]
  segments: Pick<Segment, 'id' | 'geometry' | 'state' | 'osmWayId'>[]
}

export function moveArchiveDraft(details: RouteDetails, shifts: ArchiveShift[]): RouteDetails {
  const { nodeOffsets, geometries } = archiveShiftGeometry(details, shifts)
  return { ...details, nodes: details.nodes.map(n => {
    const d = nodeOffsets.get(n.id)
    return d ? { ...n, lng: n.lng + d[0], lat: n.lat + d[1] } : n
  }), segments: details.segments.map(s => {
    const geometry = geometries.get(s.id)
    return geometry ? { ...s, geometry, lengthM: polylineLengthM(geometry.coordinates),
      state: s.state === 'snapped' ? 'snap_outdated' : s.state } : s
  }) }
}

/** Снимки черновика сохраняют порядок объектов и разделяют неизменённые линии. */
export function archiveEdits(current: RouteDetails, saved: RouteDetails): ArchiveEdits {
  return {
    nodes: current.nodes.filter((n, i) => n.lng !== saved.nodes[i].lng || n.lat !== saved.nodes[i].lat)
      .map(({ id, lat, lng }) => ({ id, lat, lng })),
    segments: current.segments.filter((s, i) => {
      const old = saved.segments[i]
      return s.geometry !== old.geometry || s.state !== old.state || s.osmWayId !== old.osmWayId
    }).map(({ id, geometry, state, osmWayId }) => ({ id, geometry, state, osmWayId }))
  }
}
