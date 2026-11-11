import { useEffect, useRef, useState } from 'react'
import * as L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { Position, TileLayer } from '@shared/model'
import { TILE_LAYER_DEFS, tileLayerDef } from '@shared/tileLayers'
import { CachedTileLayer } from './CachedTileLayer'
import { LayerSwitcher } from './LayerSwitcher'

// Район прогулки (ТЗ, раздел 7): 56,37°–57,06° с. ш., 60,14°–61,12° в. д.
const DISTRICT_BOUNDS = L.latLngBounds([56.37, 60.14], [57.06, 61.12])

/** Зум карты не выше самого детального слоя реестра (ФТ-01). */
const MAP_MAX_ZOOM = Math.max(...TILE_LAYER_DEFS.map(def => def.maxZoom))

/** Архивный трек, наложенный на карту для проверки импорта (ФТ-09). */
export interface MapOverlay {
  id: number
  name: string
  year: number
  coordinates: Position[]
}

interface MapViewProps {
  /** Импортированные архивные треки; при смене списка карта подстраивается под них. */
  overlays: MapOverlay[]
  /** Переключаться на OSM, когда подложка стабильно не отвечает (5.3 ТЗ, настройка). */
  autoFallbackOsm: boolean
}

/** Вид карты (центр и зум), переносимый при пересоздании из-за смены проекции. */
interface MapViewState {
  center: L.LatLng
  zoom: number
}

export function MapView({ overlays, autoFallbackOsm }: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<MapViewState | null>(null)
  // Актуальная карта в обход React-state: в одном коммите effects видят старый
  // state, а карта уже пересоздана (см. isCurrentMap ниже).
  const mapRef = useRef<L.Map | null>(null)
  const previousOverlaysRef = useRef(overlays)
  const [map, setMap] = useState<L.Map | null>(null)
  const [activeLayer, setActiveLayer] = useState<TileLayer>('osm')
  const [notice, setNotice] = useState<string | null>(null)

  const activeDef = tileLayerDef(activeLayer)

  // Тайлы Яндекса — EPSG:3395, OSM и Google — EPSG:3857, а CRS задаётся только
  // при создании карты (L.Map). При смене проекции карта пересоздаётся с тем же
  // центром и зумом, поэтому координаты маршрута не меняются (критерий ФТ-01).
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const created = L.map(container, {
      crs: activeDef.projection === 'EPSG:3395' ? L.CRS.EPSG3395 : L.CRS.EPSG3857,
      maxZoom: MAP_MAX_ZOOM
    })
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

  // При смене проекции cleanup'ы и setup'ы одного коммита выполняются со
  // старым map-state: эффект подложки мог бы добавить слой в уже уничтоженную
  // карту (падение в getPane). Пропускаем устаревший запуск — слой добавится
  // в новом коммите, когда map обновится.
  function isCurrentMap(instance: L.Map | null): instance is L.Map {
    return instance !== null && mapRef.current === instance
  }

  // Подложка: все тайлы идут через IPC из кэша или сети основного процесса.
  useEffect(() => {
    if (!isCurrentMap(map)) return

    const layer = new CachedTileLayer({
      layerDef: activeDef,
      minZoom: activeDef.minZoom,
      maxNativeZoom: activeDef.maxZoom,
      maxZoom: MAP_MAX_ZOOM,
      attribution: activeDef.attribution,
      onUnavailable: () => {
        // Для самого OSM откатываться некуда: серые тайлы показывают офлайн.
        if (activeDef.id === 'osm') return
        // Переключение на OSM (5.3 ТЗ) — опциональная настройка: без неё
        // остаёмся на выбранном слое с серыми тайлами «нет в кэше».
        if (autoFallbackOsm) setActiveLayer('osm')
        setNotice(
          `Слой «${activeDef.title}» недоступен${autoFallbackOsm ? ' — включён OpenStreetMap' : ''}`
        )
      }
    })
    layer.addTo(map)

    return () => {
      layer.remove()
    }
  }, [map, activeDef, autoFallbackOsm])

  // Треки архива поверх подложки; добавляются заново при пересоздании карты.
  useEffect(() => {
    if (!isCurrentMap(map)) return

    const group = L.layerGroup()
    const bounds = L.latLngBounds([])
    for (const overlay of overlays) {
      const latlngs: L.LatLngExpression[] = overlay.coordinates.map(([lng, lat]) => [lat, lng])
      L.polyline(latlngs, {
        color: '#8b0000',
        weight: 3,
        opacity: 0.85,
        dashArray: '7 5'
      })
        .bindTooltip(`${overlay.name} · ${overlay.year}`)
        .addTo(group)
      for (const latlng of latlngs) bounds.extend(latlng as L.LatLngTuple)
    }
    group.addTo(map)

    // Подстраиваемся только под смену треков, а не под пересоздание карты.
    const overlaysChanged = previousOverlaysRef.current !== overlays
    previousOverlaysRef.current = overlays
    if (overlaysChanged && bounds.isValid()) map.fitBounds(bounds, { padding: [24, 24] })

    return () => {
      group.remove()
    }
  }, [map, overlays])

  // Уведомление о переключении слоя исчезает само.
  useEffect(() => {
    if (notice === null) return
    const timer = window.setTimeout(() => setNotice(null), 6000)
    return () => window.clearTimeout(timer)
  }, [notice])

  return (
    <div className="map-view">
      <div ref={containerRef} className="map-view__canvas" />
      <LayerSwitcher active={activeLayer} onSelect={setActiveLayer} />
      {notice !== null && <div className="map-notice">{notice}</div>}
    </div>
  )
}
