import { OSM_ROADS_MIN_ZOOM, type District } from '@shared/osm'
import type { RouteSummary } from '@shared/ipc'
import type { TileLayer } from '@shared/model'
import { useEffect, useRef, type ReactNode } from 'react'
import { useMap } from '../../components/MapView'
import { Button } from '../../components/ui'

// Слои и подложки (ФТ-01, макет E9): выбор подложки, архивный трек поверх,
// скрытые варианты пунктиром, яркость подложки.

const BASEMAPS: { id: TileLayer; title: string; hint: string }[] = [
  { id: 'osm', title: 'OpenStreetMap', hint: 'данные для расчётов' },
  { id: 'google_sat', title: 'Спутник Google', hint: 'только фон' },
  { id: 'yandex_sat', title: 'Спутник Яндекс', hint: 'только фон' }
]

/** Короткие подписи для переключателя над картой. */
export const BASEMAP_SHORT: Record<TileLayer, string> = {
  osm: 'OSM',
  google_sat: 'Google',
  yandex_sat: 'Яндекс'
}

export const BASEMAP_TITLE: Record<TileLayer, string> = {
  osm: 'OpenStreetMap',
  google_sat: 'Спутник Google',
  yandex_sat: 'Спутник Яндекс'
}

export function BasemapSwitch({ layer, onLayer, children }: {
  layer: TileLayer
  onLayer: (layer: TileLayer) => void
  children?: ReactNode
}) {
  return <div className="basemap-switch floating" role="group" aria-label="Подложка карты">
    {BASEMAPS.map(({ id }) => (
      <button key={id} type="button" aria-pressed={layer === id}
        className={`basemap-switch__item${layer === id ? ' basemap-switch__item--active' : ''}`}
        onClick={() => onLayer(id)}>{BASEMAP_SHORT[id]}</button>
    ))}
    {children}
  </div>
}

interface LayerPanelProps {
  showRoads: boolean
  onRoads: (show: boolean) => void
  layer: TileLayer
  onLayer: (layer: TileLayer) => void
  /** Слои, отключённые после сбоя сети (5.3 ТЗ). */
  unavailable: ReadonlySet<TileLayer>
  archive: RouteSummary[]
  archiveTrackId: number | null
  onArchiveTrack: (routeId: number | null) => void
  showSegmentLabels: boolean
  onSegmentLabels: (show: boolean) => void
  showHiddenDashed: boolean
  onShowHiddenDashed: (value: boolean) => void
  brightness: number
  onBrightness: (value: number) => void
  /** Подготовить видимую область к работе без интернета. */
  onPrefetchArea?: (area: District) => void
  onClose: () => void
}

export function LayerPanel(props: LayerPanelProps) {
  const panelRef = useRef<HTMLElement>(null)
  const { map } = useMap()
  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose

  // Закрывается щелчком мимо панели и кнопки слоёв.
  useEffect(() => {
    function onPointerDown(event: MouseEvent): void {
      const target = event.target
      if (target instanceof Element) {
        if (panelRef.current?.contains(target) || target.closest('.layers-toggle') || target.closest('.menu')) return
      }
      onCloseRef.current()
    }
    window.addEventListener('mousedown', onPointerDown, true)
    return () => window.removeEventListener('mousedown', onPointerDown, true)
  }, [])

  return (
    <section ref={panelRef} className="layer-panel floating" aria-label="Слои и подложки">
      <div className="section-label">Подложка</div>
      <div className="layer-panel__group" role="radiogroup">
        {BASEMAPS.map(basemap => {
          const failed = props.unavailable.has(basemap.id)
          return (
            <label key={basemap.id} className="layer-option">
              <input
                type="radio"
                name="basemap"
                checked={props.layer === basemap.id}
                onClick={() => { if (failed && props.layer === basemap.id) props.onLayer(basemap.id) }}
                onChange={() => props.onLayer(basemap.id)}
              />
              <span>
                <span className="layer-option__title">{basemap.title}</span>
                <span className={`layer-option__hint${failed ? ' text-danger' : ''}`}>
                  {failed ? 'недоступен' : basemap.hint}
                </span>
              </span>
            </label>
          )
        })}
      </div>

      <div className="layer-panel__divider" />
      <div className="section-label">Слои</div>
      <div className="layer-panel__group">
        <label className="check-row" title={`Локальные тропы и дороги видны с уровня приближения ${OSM_ROADS_MIN_ZOOM}`}>
          <input type="checkbox" checked={props.showRoads} onChange={e => props.onRoads(e.target.checked)} />
          Тропы и дороги OSM
        </label>
        <div className="check-row layer-panel__archive">
          <input
            id="layer-archive"
            type="checkbox"
            checked={props.archiveTrackId !== null}
            disabled={props.archive.length === 0}
            onChange={event => props.onArchiveTrack(event.target.checked ? (props.archive[0]?.route.id ?? null) : null)}
          />
          <label htmlFor="layer-archive">Архивный трек поверх</label>
          <select
            className="select layer-panel__select"
            value={props.archiveTrackId ?? ''}
            disabled={props.archive.length === 0}
            aria-label="Архивный трек"
            onChange={event => props.onArchiveTrack(event.target.value === '' ? null : Number(event.target.value))}
          >
            <option value="">{props.archive.length === 0 ? 'архив пуст' : '—'}</option>
            {props.archive.map(track => (
              <option key={track.route.id} value={track.route.id}>
                {track.route.year} · {track.route.name}
              </option>
            ))}
          </select>
        </div>
        <label className="check-row">
          <input type="checkbox" checked={props.showSegmentLabels} onChange={e => props.onSegmentLabels(e.target.checked)} />
          Подписи участков (длина, время)
        </label>
        <label className="check-row">
          <input
            type="checkbox"
            checked={props.showHiddenDashed}
            onChange={event => props.onShowHiddenDashed(event.target.checked)}
          />
          Скрытые варианты — пунктиром
        </label>
      </div>

      <div className="layer-panel__divider" />
      <div className="binding-legend" aria-label="Обозначения участков">
        <span>Привязан к тропе</span><span>Без привязки</span>
      </div>
      <div className="layer-panel__brightness">
        <span>Яркость подложки</span>
        <span className="mono muted">{Math.round(props.brightness * 100)} %</span>
      </div>
      <input
        type="range"
        min={20}
        max={100}
        step={5}
        value={Math.round(props.brightness * 100)}
        aria-label="Яркость подложки"
        onChange={event => props.onBrightness(Number(event.target.value) / 100)}
      />
      {props.onPrefetchArea && map && (
        <>
          <div className="layer-panel__divider" />
          <Button small icon="download" onClick={() => {
            const bounds = map.getBounds()
            props.onPrefetchArea?.({ minLat: bounds.getSouth(), minLng: bounds.getWest(), maxLat: bounds.getNorth(), maxLng: bounds.getEast() })
          }}>
            Сохранить область для работы без сети…
          </Button>
        </>
      )}
    </section>
  )
}
