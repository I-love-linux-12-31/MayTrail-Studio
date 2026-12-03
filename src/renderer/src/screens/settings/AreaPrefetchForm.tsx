import { useEffect, useRef, useState } from 'react'
import { TILE_LAYERS, type Position, type Route, type TileLayer } from '@shared/model'
import {
  PREFETCH_MAX_ZOOM,
  PREFETCH_MIN_ZOOM,
  type AreaPrefetchEstimate,
  type AreaPrefetchRequest,
  type AreaPrefetchStatus
} from '@shared/offline'
import type { District } from '@shared/osm'
import { tileLayerDef } from '@shared/tileLayers'
import { useToasts } from '../../components/Toasts'
import { Button, Callout } from '../../components/ui'
import { useOnline } from '../../lib/useOnline'
import { describeError, formatBytes, plural } from '../../lib/format'

// Заблаговременная загрузка области (ФТ-06, ФТ-15): тропы OSM для привязки и
// подложки выбранных масштабов. Форма общая для настроек и редактора;
// загрузка идёт в основном процессе и продолжается после закрытия формы.

const SIDES = [
  { key: 'minLat', title: 'Юг' },
  { key: 'minLng', title: 'Запад' },
  { key: 'maxLat', title: 'Север' },
  { key: 'maxLng', title: 'Восток' }
] as const

const MAX_ZOOM = Math.max(...Object.values(PREFETCH_MAX_ZOOM))
const ZOOMS = Array.from({ length: MAX_ZOOM - PREFETCH_MIN_ZOOM + 1 }, (_, i) => PREFETCH_MIN_ZOOM + i)
/** Запас вокруг маршрута: подходы и соседние тропы. */
const ROUTE_MARGIN_M = 1000

function fieldsOf(area: District): string[] {
  return SIDES.map(side => String(Math.round(area[side.key] * 1e5) / 1e5))
}

function parseFields(fields: string[]): District | null {
  const values = fields.map(text => (text.trim() === '' ? NaN : Number(text.replace(',', '.').trim())))
  if (!values.every(Number.isFinite)) return null
  const [minLat, minLng, maxLat, maxLng] = values
  return { minLat, minLng, maxLat, maxLng }
}

function routeArea(points: Position[]): District | null {
  if (points.length === 0) return null
  const lat = ROUTE_MARGIN_M / 111_195
  const lngs = points.map(p => p[0]), lats = points.map(p => p[1])
  const minLat = Math.min(...lats), maxLat = Math.max(...lats)
  const lng = lat / Math.cos((Math.max(Math.abs(minLat), Math.abs(maxLat)) * Math.PI) / 180)
  return { minLat: minLat - lat, maxLat: maxLat + lat, minLng: Math.min(...lngs) - lng, maxLng: Math.max(...lngs) + lng }
}

function count(value: number): string {
  return value.toLocaleString('ru-RU')
}

function tiles(value: number): string {
  return `${count(value)} ${plural(value, 'фрагмент', 'фрагмента', 'фрагментов')}`
}

function boundsText(d: District): string {
  return `${fieldsOf(d)[0]}°, ${fieldsOf(d)[1]}° — ${fieldsOf(d)[2]}°, ${fieldsOf(d)[3]}°`
}

interface AreaPrefetchFormProps {
  /** Начальная область; null — район OSM из настроек. */
  initialArea: District | null
  /** Подпись начальной области, например «видимая область карты». */
  initialLabel?: string
}

export function AreaPrefetchForm({ initialArea, initialLabel }: AreaPrefetchFormProps) {
  const online = useOnline()
  const toasts = useToasts()
  const [fields, setFields] = useState<string[] | null>(initialArea ? fieldsOf(initialArea) : null)
  const [district, setDistrict] = useState<District | null>(null)
  const [routes, setRoutes] = useState<Route[]>([])
  const [trails, setTrails] = useState(true)
  const [layers, setLayers] = useState<TileLayer[]>(['osm'])
  const [minZoom, setMinZoom] = useState(10)
  // До 15 весь район по умолчанию укладывается в лимит одной загрузки.
  const [maxZoom, setMaxZoom] = useState(15)
  const [estimate, setEstimate] = useState<AreaPrefetchEstimate | null>(null)
  const [estimateError, setEstimateError] = useState<string | null>(null)
  const [status, setStatus] = useState<AreaPrefetchStatus | null>(null)
  const [pending, setPending] = useState(false)

  useEffect(() => {
    let cancelled = false
    window.maytrail.osmStatus().then(osm => {
      if (cancelled) return
      setDistrict(osm.district)
      setFields(current => current ?? fieldsOf(osm.district))
    }).catch((reason: unknown) => toasts.show({ kind: 'error', text: describeError(reason) }))
    window.maytrail.listRoutes().then(list => { if (!cancelled) setRoutes(list) }).catch(() => undefined)
    return () => { cancelled = true }
  }, [toasts])

  // Состояние загрузки общее для приложения: её могли начать в другом окне формы.
  const running = status?.running === true
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    async function refresh(): Promise<void> {
      try {
        const next = await window.maytrail.areaPrefetchStatus()
        if (cancelled) return
        setStatus(next)
        if (next.running) timer = setTimeout(() => void refresh(), 700)
      } catch (reason) {
        if (!cancelled) setEstimateError(describeError(reason))
      }
    }
    void refresh()
    return () => { cancelled = true; clearTimeout(timer) }
  }, [running])

  const area = fields ? parseFields(fields) : null
  const request: AreaPrefetchRequest | null = area ? { area, trails, layers, minZoom, maxZoom } : null
  const requestKey = request ? JSON.stringify(request) : null
  const latest = useRef<string | null>(null)

  // Оценка после паузы в наборе; после окончания загрузки — заново (кэш изменился).
  useEffect(() => {
    latest.current = requestKey
    if (requestKey === null) {
      setEstimate(null)
      setEstimateError(fields ? 'Введите границы числами' : null)
      return
    }
    const timer = setTimeout(() => {
      window.maytrail.estimateAreaPrefetch(JSON.parse(requestKey) as AreaPrefetchRequest)
        .then(next => { if (latest.current === requestKey) { setEstimate(next); setEstimateError(null) } })
        .catch((reason: unknown) => { if (latest.current === requestKey) { setEstimate(null); setEstimateError(describeError(reason)) } })
    }, 300)
    return () => clearTimeout(timer)
  }, [requestKey, running, fields])

  async function start(): Promise<void> {
    if (request === null || pending || !online) return
    setPending(true)
    try {
      setStatus(await window.maytrail.startAreaPrefetch(request))
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
    } finally {
      setPending(false)
    }
  }

  async function stop(): Promise<void> {
    setPending(true)
    try {
      setStatus(await window.maytrail.stopAreaPrefetch())
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
    } finally {
      setPending(false)
    }
  }

  async function pickRoute(routeId: number): Promise<void> {
    try {
      const details = await window.maytrail.getRouteDetails(routeId)
      const bounds = routeArea(details.segments.flatMap(segment => segment.geometry.coordinates))
      if (bounds === null) toasts.show({ text: 'У маршрута ещё нет линий' })
      else setFields(fieldsOf(bounds))
    } catch (reason) {
      toasts.show({ kind: 'error', text: describeError(reason) })
    }
  }

  function toggleLayer(layer: TileLayer, checked: boolean): void {
    setLayers(current => TILE_LAYERS.filter(item => (item === layer ? checked : current.includes(item))))
  }

  const nothingToDo = estimate !== null && estimate.downloadTiles === 0 && estimate.trails.pending === 0

  return (
    <div className="prefetch">
      <div className="prefetch__group">
        <div className="prefetch__head">
          <span className="section-label">Область</span>
          <div className="prefetch__presets">
            {initialArea && initialLabel && (
              <Button small disabled={running} onClick={() => setFields(fieldsOf(initialArea))}>{initialLabel}</Button>
            )}
            {district && <Button small disabled={running} onClick={() => setFields(fieldsOf(district))}>Район OSM</Button>}
            {routes.length > 0 && (
              <select className="select prefetch__route" value="" disabled={running} aria-label="Область маршрута"
                onChange={event => { if (event.target.value) void pickRoute(Number(event.target.value)) }}>
                <option value="">По маршруту…</option>
                {routes.map(route => (
                  <option key={route.id} value={route.id}>{route.year} · {route.name}{route.isArchive ? ' (архив)' : ''}</option>
                ))}
              </select>
            )}
          </div>
        </div>
        <div className="prefetch__bounds">
          {SIDES.map((side, i) => (
            <label key={side.key} className="field">
              <span className="field__label">{side.title}</span>
              <input className="input input--mono" inputMode="decimal" disabled={running || fields === null}
                value={fields?.[i] ?? ''} aria-label={`${side.title}, градусы`}
                onChange={event => setFields(current => current && current.map((value, j) => (j === i ? event.target.value : value)))} />
            </label>
          ))}
        </div>
      </div>

      <div className="prefetch__group">
        <span className="section-label">Что загрузить</span>
        <label className="check-row">
          <input type="checkbox" checked={trails} disabled={running} onChange={event => setTrails(event.target.checked)} />
          Дороги и тропы OSM для привязки
        </label>
        {TILE_LAYERS.map(layer => (
          <label key={layer} className="check-row">
            <input type="checkbox" checked={layers.includes(layer)} disabled={running}
              onChange={event => toggleLayer(layer, event.target.checked)} />
            Подложка «{tileLayerDef(layer).title}»
            <span className="muted">до масштаба {PREFETCH_MAX_ZOOM[layer]}</span>
          </label>
        ))}
        <div className="prefetch__zoom">
          <span>Масштаб подложек от</span>
          <select className="select prefetch__zoom-select" value={minZoom} disabled={running} aria-label="Наименьший масштаб"
            onChange={event => { const z = Number(event.target.value); setMinZoom(z); if (z > maxZoom) setMaxZoom(z) }}>
            {ZOOMS.map(z => <option key={z} value={z}>{z}</option>)}
          </select>
          <span>до</span>
          <select className="select prefetch__zoom-select" value={maxZoom} disabled={running} aria-label="Наибольший масштаб"
            onChange={event => { const z = Number(event.target.value); setMaxZoom(z); if (z < minZoom) setMinZoom(z) }}>
            {ZOOMS.map(z => <option key={z} value={z}>{z}</option>)}
          </select>
        </div>
      </div>

      {!running && estimate !== null && (
        <div className="prefetch__estimate" aria-live="polite">
          {trails && (
            <div className="prefetch__line">
              <span>Тропы OSM</span>
              <span className="mono muted">
                {estimate.trails.pending === 0 ? 'уже загружены'
                  : `нужно ${count(estimate.trails.pending)} из ${count(estimate.trails.cells)} ${plural(estimate.trails.cells, 'ячейки', 'ячеек', 'ячеек')} ≈ 2 × 1 км`}
              </span>
            </div>
          )}
          {estimate.layers.map(item => (
            <div key={item.layer} className="prefetch__line">
              <span>{tileLayerDef(item.layer).title}</span>
              <span className="mono muted">
                {item.minZoom > item.maxZoom ? 'пропущен'
                  : `z${item.minZoom}–${item.maxZoom} · ${tiles(item.tiles)} · в кэше ${count(item.cached)} · ≈ ${formatBytes(item.estimatedBytes)}`}
              </span>
            </div>
          ))}
          {layers.length > 0 && (
            <div className="prefetch__line prefetch__line--total">
              <span>Загрузить</span>
              <span className="mono">{tiles(estimate.downloadTiles)} · ≈ {formatBytes(estimate.estimatedBytes)}</span>
            </div>
          )}
        </div>
      )}
      {!running && estimate?.warnings.map(text => <Callout key={text} kind="warning">{text}</Callout>)}
      {!running && estimate?.blocker && <Callout kind="danger">{estimate.blocker}</Callout>}
      {!running && estimateError && <Callout kind="danger">{estimateError}</Callout>}

      {status !== null && status.phase !== 'idle' && <PrefetchProgress status={status} />}

      <div className="prefetch__actions">
        {running ? (
          <Button icon="x" disabled={pending} onClick={() => void stop()}>Остановить</Button>
        ) : (
          <Button variant="primary" icon="download" disabled={!online || pending || request === null || estimate === null || estimate.blocker !== null || nothingToDo}
            onClick={() => void start()}>
            Загрузить область
          </Button>
        )}
        <span className="muted prefetch__note">
          {running ? 'Загрузка продолжится, даже если закрыть это окно'
            : nothingToDo ? 'Область уже полностью в кэше'
            : !online ? 'Нет интернета. Загрузка области доступна после подключения.' : 'Нужен интернет. Загрузка идёт в фоне'}
        </span>
      </div>
    </div>
  )
}

function PrefetchProgress({ status }: { status: AreaPrefetchStatus }) {
  const { trails, tiles: t } = status
  const share = status.phase === 'trails'
    ? (trails.total ? trails.completed / trails.total : 0)
    : (t.total ? t.completed / t.total : 1)
  const layerTitle = t.layer ? tileLayerDef(t.layer).title : null
  const finished = status.phase === 'done' || status.phase === 'stopped'
  return (
    <div className="prefetch__progress" role="status">
      <div className="prefetch__line">
        <strong>
          {status.phase === 'trails' ? (trails.retrying ? 'Серверы OSM недоступны — ждём повторного запроса' : 'Загрузка троп OSM')
            : status.phase === 'tiles' ? `Загрузка подложки${layerTitle ? ` «${layerTitle}»` : ''}`
            : status.phase === 'stopped' ? 'Загрузка остановлена' : 'Загрузка завершена'}
        </strong>
        <span className="mono muted">
          {status.phase === 'trails' ? `${count(trails.completed)} из ${count(trails.total)}` : `${count(t.completed)} из ${count(t.total)}`}
        </span>
      </div>
      {!finished && <div className="progress"><span className="progress__bar" style={{ width: `${Math.round(share * 100)}%` }} /></div>}
      {status.request && <div className="muted">Область {boundsText(status.request.area)}</div>}
      {(finished || status.phase === 'tiles') && (
        <div className="muted">
          {status.request?.trails && <>Тропы: {trails.total === 0 ? 'уже были загружены' : `${count(trails.ways)} ${plural(trails.ways, 'дорога', 'дороги', 'дорог')}`}. </>}
          {t.total > 0 && <>
            Подложки: загружено {count(t.downloaded)} ({formatBytes(t.bytes)}), уже в кэше {count(t.cached)}
            {t.missing > 0 && <>, нет у источника {count(t.missing)}</>}
            {t.failed > 0 && <>, ошибок {count(t.failed)}</>}.
          </>}
        </div>
      )}
      {trails.error && <Callout kind="danger">Тропы не загружены: {trails.error}</Callout>}
      {status.layerErrors.map(item => (
        <Callout key={item.layer} kind="danger">
          Подложка «{tileLayerDef(item.layer).title}» недоступна, её загрузка прекращена: {item.message}
        </Callout>
      ))}
      {status.error && <Callout kind="danger">{status.error}</Callout>}
    </div>
  )
}
