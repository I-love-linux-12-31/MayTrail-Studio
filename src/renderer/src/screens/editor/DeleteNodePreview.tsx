import { useEffect, useRef, useState } from 'react'
import * as L from 'leaflet'
import type { EditorDetails, NodeDeletionPreview } from '@shared/ipc'
import type { LineString, Position } from '@shared/model'
import { fitToLines, type VariantLayer } from '../../components/MapLayers'
import { useMap } from '../../components/MapView'
import { Button } from '../../components/ui'
import { describeError } from '../../lib/format'

export interface DeleteTarget {
  approved?: { id: number; letter: string }
  nodeId: number
  variantId: number
  from: Position
  label: string
}

export function DeleteNodePreview({ routeId, target, layers, onCancel, onSaved }: {
  routeId: number; target: DeleteTarget; layers: VariantLayer[]
  onCancel: () => void; onSaved: (details: EditorDetails) => void
}) {
  const { map, isCurrent } = useMap()
  const [preview, setPreview] = useState<NodeDeletionPreview | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const committing = useRef(false)
  useEffect(() => {
    let closed = false
    window.maytrail.previewDeleteNode(routeId, target.nodeId, target.from, target.variantId)
      .then(value => { if (!closed) setPreview(value) })
      .catch(reason => { if (!closed) setError(describeError(reason)) })
    return () => { closed = true }
  }, [routeId, target])

  useEffect(() => {
    if (!isCurrent(map) || !preview) return
    const group = L.layerGroup().addTo(map)
    const center = map.getCenter(), zoom = map.getZoom()
    const draw = (line: LineString, style: L.PolylineOptions) =>
      L.polyline(line.coordinates.map(([lng, lat]) => L.latLng(lat, lng)), { ...style, interactive: false }).addTo(group)
    const seen = new Set<number>()
    for (const layer of layers) {
      if (layer.hidden) continue
      for (const { segment } of layer.stats.segments) {
        if (seen.has(segment.id) || segment.startNodeId === target.nodeId || segment.endNodeId === target.nodeId) continue
        seen.add(segment.id)
        draw(segment.geometry, { color: '#747474', opacity: 0.6, weight: 3 })
      }
    }
    for (const line of preview.before) draw(line, { color: '#bc3b39', dashArray: '7 6', weight: 7, className: 'delete-preview-before' })
    for (const line of preview.after) draw(line, { color: '#167852', weight: 3, className: 'delete-preview-after' })
    L.circleMarker([target.from[1], target.from[0]], { radius: 6, color: '#bc3b39', fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(group)
    fitToLines(map, preview.before, { animate: false, paddingTopLeft: [40, 35], paddingBottomRight: [40, 170], maxZoom: 19 })
    return () => {
      group.remove()
      if (isCurrent(map)) map.setView(center, zoom, { animate: false })
    }
  }, [map, isCurrent, preview, layers, target])

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        if (!committing.current) onCancel()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [onCancel])

  async function confirm() {
    if (committing.current || !preview || error) return
    committing.current = true
    setBusy(true)
    try {
      onSaved(await window.maytrail.deleteRouteNode(routeId, target.nodeId, target.from, target.variantId, preview.version, target.approved?.id))
    } catch (reason) {
      setError(describeError(reason))
      setBusy(false)
      committing.current = false
    }
  }

  return <section className="delete-node-preview floating" role="dialog" aria-label="Предпросмотр удаления узла">
    <strong>Удалить {target.label.toLocaleLowerCase('ru')}?</strong>
    {error ? <span role="alert">{error}</span> : preview ? <>
      <span className="delete-preview-key">До удаления</span>
      {preview.after.length ? <span className="delete-preview-key after">После удаления</span> : <span>Все прилегающие участки будут удалены.</span>}
    </> : <span role="status">Рассчитываем изменения…</span>}
    {target.approved && <span>После удаления вариант {target.approved.letter} перейдёт в черновик.</span>}
    <div className="delete-preview-actions">
      <Button autoFocus disabled={busy} onClick={onCancel}>Отмена</Button>
      <Button variant="danger" disabled={!preview || busy || !!error} onClick={() => void confirm()}>Удалить узел</Button>
    </div>
  </section>
}
