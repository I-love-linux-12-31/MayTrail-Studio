import { useCallback, useEffect, useState } from 'react'
import type { TileLayer } from '@shared/model'
import { useToasts } from '../../components/Toasts'
import { useViewPreferences } from '../../lib/theme'
import { useWorkspace } from '../workspace/WorkspaceContext'
import { BASEMAP_TITLE } from './LayerPanel'

/**
 * Подложка карты (ФТ-01) с переключением на OpenStreetMap, когда слой
 * стабильно не отвечает (5.3 ТЗ; настройка «авто-переключение»), и
 * приглушением OSM в тёмной теме (макет S4).
 */
export function useBasemap() {
  const { settings } = useWorkspace()
  const toasts = useToasts()
  const view = useViewPreferences()
  const [layer, setLayerState] = useState<TileLayer>('osm')
  const [layerRevision, setLayerRevision] = useState(0)
  const [unavailable, setUnavailable] = useState<ReadonlySet<TileLayer>>(new Set())
  const autoFallback = settings?.autoFallbackOsm ?? true

  const setLayer = useCallback((next: TileLayer) => {
    // Выбор слоя вручную — новая попытка, даже если он недавно падал.
    setUnavailable(current => {
      if (!current.has(next)) return current
      const copy = new Set(current)
      copy.delete(next)
      return copy
    })
    setLayerState(next)
    setLayerRevision(value => value + 1)
  }, [])

  useEffect(() => {
    const reconnect = () => setLayer(layer)
    window.addEventListener('online', reconnect)
    return () => window.removeEventListener('online', reconnect)
  }, [layer, setLayer])

  const onUnavailable = useCallback(
    (failed: TileLayer) => {
      // Для самого OSM откатываться некуда: серые тайлы «нет в кэше» и так видны.
      if (failed === 'osm') return
      setUnavailable(current => new Set(current).add(failed))
      if (autoFallback) setLayerState('osm')
      toasts.show({
        kind: 'error',
        text: `${BASEMAP_TITLE[failed]} недоступен${autoFallback ? ' — переключено на OpenStreetMap' : ''}`,
        action: { label: 'Повторить', onClick: () => setLayer(failed) }
      })
    },
    [autoFallback, toasts, setLayer]
  )

  return {
    layer,
    layerRevision,
    setLayer,
    unavailable,
    onUnavailable,
    dimTiles: view.resolved === 'dark' && view.darkMap && layer === 'osm',
    theme: view.resolved
  }
}
