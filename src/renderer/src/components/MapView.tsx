import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import * as L from 'leaflet'
import { DEFAULT_MAP_DISTRICT } from '@shared/osm'
import type { TileLayer } from '@shared/model'
import { TILE_LAYER_DEFS, tileLayerDef } from '@shared/tileLayers'
import { CachedTileLayer } from './CachedTileLayer'

// Карта (ФТ-01, ФТ-15): подложка через IPC из кэша или сети основного
// процесса, слои маршрута — дочерними компонентами через useMap(). Сама карта
// занимает весь контейнер; панели редактора лежат поверх неё.

// Район прогулки (ТЗ, раздел 7): 56,37°–57,06° с. ш., 60,14°–61,12° в. д.
const { minLat, minLng, maxLat, maxLng } = DEFAULT_MAP_DISTRICT
const DISTRICT_BOUNDS = L.latLngBounds([minLat, minLng], [maxLat, maxLng])

/** Зум карты не выше самого детального слоя реестра (ФТ-01). */
const MAP_MAX_ZOOM = Math.max(...TILE_LAYER_DEFS.map(def => def.maxZoom))

interface MapContextValue {
  map: L.Map | null
  /** false — карта уже пересоздана, а эффект видит старый экземпляр. */
  isCurrent: (map: L.Map | null) => map is L.Map
}

const MapContext = createContext<MapContextValue>({ map: null, isCurrent: (_map): _map is L.Map => false })

/** Текущая карта Leaflet для слоёв и элементов управления внутри MapView. */
export function useMap(): MapContextValue {
  return useContext(MapContext)
}

interface MapViewProps {
  layer: TileLayer
  /** Слой стабильно не отвечает по сети (5.3 ТЗ) — решение о переключении за родителем. */
  onLayerUnavailable?: (layer: TileLayer) => void
  /** Яркость подложки 0…1 (макет E9). */
  brightness?: number
  /** Приглушить подложку в тёмной теме (макет S4, «Карта в тёмной теме»). */
  dimTiles?: boolean
  onMapClick?: (event: L.LeafletMouseEvent) => void
  children?: ReactNode
}

/** Вид карты (центр и зум), переносимый при пересоздании из-за смены проекции. */
interface MapViewState {
  center: L.LatLng
  zoom: number
}

export function MapView({ layer, onLayerUnavailable, brightness = 1, dimTiles = false, onMapClick, children }: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<MapViewState | null>(null)
  // Актуальная карта в обход React-state: в одном коммите effects видят старый
  // state, а карта уже пересоздана (см. isCurrent).
  const mapRef = useRef<L.Map | null>(null)
  const tileLayerRef = useRef<CachedTileLayer | null>(null)
  const callbacksRef = useRef({ onLayerUnavailable, onMapClick })
  callbacksRef.current = { onLayerUnavailable, onMapClick }
  const [map, setMap] = useState<L.Map | null>(null)

  const activeDef = tileLayerDef(layer)

  // Тайлы Яндекса — EPSG:3395, OSM и Google — EPSG:3857, а CRS задаётся только
  // при создании карты (L.Map). При смене проекции карта пересоздаётся с тем же
  // центром и зумом, поэтому координаты маршрута не меняются (критерий ФТ-01).
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const created = L.map(container, {
      crs: activeDef.projection === 'EPSG:3395' ? L.CRS.EPSG3395 : L.CRS.EPSG3857,
      maxZoom: MAP_MAX_ZOOM,
      zoomControl: false,
      attributionControl: false
    })
    L.control.attribution({ position: 'bottomright', prefix: false }).addTo(created)
    L.control.scale({ position: 'bottomright', imperial: false }).addTo(created)
    created.on('click', event => callbacksRef.current.onMapClick?.(event))

    const previous = viewRef.current
    if (previous !== null) created.setView(previous.center, previous.zoom)
    else created.fitBounds(DISTRICT_BOUNDS)
    mapRef.current = created
    setMap(created)

    return () => {
      viewRef.current = { center: created.getCenter(), zoom: created.getZoom() }
      created.remove()
      mapRef.current = null
      setMap(null)
    }
  }, [activeDef.projection])

  const isCurrent = useCallback((instance: L.Map | null): instance is L.Map => {
    return instance !== null && mapRef.current === instance
  }, [])

  // Подложка: все тайлы идут через IPC из кэша или сети основного процесса.
  useEffect(() => {
    if (!isCurrent(map)) return

    const tileLayer = new CachedTileLayer({
      layerDef: activeDef,
      minZoom: activeDef.minZoom,
      maxNativeZoom: activeDef.maxZoom,
      maxZoom: MAP_MAX_ZOOM,
      attribution: activeDef.attribution,
      onUnavailable: () => {
        if (tileLayerRef.current === tileLayer && navigator.onLine) callbacksRef.current.onLayerUnavailable?.(activeDef.id)
      }
    })
    tileLayer.addTo(map)
    tileLayerRef.current = tileLayer

    // После подключения загружаем видимую область, даже если пользователь не двигал карту.
    const retry = () => tileLayer.redraw()
    window.addEventListener('online', retry)
    return () => {
      window.removeEventListener('online', retry)
      tileLayer.remove()
      tileLayerRef.current = null
    }
  }, [map, activeDef])

  useEffect(() => {
    tileLayerRef.current?.setOpacity(brightness)
  }, [brightness, map, activeDef])

  return (
    <MapContext.Provider value={{ map, isCurrent }}>
      <div className={`map-view${dimTiles ? ' map-view--dim' : ''}`}>
        <div ref={containerRef} className="map-view__canvas" />
        {children}
      </div>
    </MapContext.Provider>
  )
}
