import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArchiveCandidate, ArchiveSearch } from '@shared/archiveAlignment'
import type { SegmentDetails } from '@shared/ipc'
import { Button } from '../../components/ui'
import { describeError } from '../../lib/format'

import { SnapTargets } from '../editor/SnapTargets'

const referenceLine = (candidate: ArchiveCandidate) => candidate.reference

/** С чем сопоставить участок: соседний год, ориентир сравнения или тропы OSM. */
export interface MatchSource {
  key: 'year' | 'reference' | 'osm'
  label: string
  year: number | null
  reference?: ArchiveSearch['reference']
}

interface Props {
  mapPicking: boolean
  segment: SegmentDetails
  routeId: number
  /** Порядок — по умолчанию; при выборе на карте первыми идут тропы. */
  sources: MatchSource[]
  tolerance: number
  saving: boolean
  onPreview: (candidate: ArchiveCandidate | null) => void
  onAccept: (candidate: ArchiveCandidate | null) => void
}

export function ArchiveMatchPanel({ segment, routeId, sources, tolerance, saving, mapPicking, onPreview, onAccept }: Props) {
  const [preferredSource, setSource] = useState<MatchSource['key'] | null>(null)
  const source = sources.find(s => s.key === preferredSource) ??
    (mapPicking ? sources.find(s => s.key === 'osm') : undefined) ?? sources[0]
  const available = source !== undefined
  const year = source?.year ?? null
  const referenceRouteId = source?.reference?.routeId
  const referenceVariantId = source?.reference?.variantId ?? null
  const [choices, setChoices] = useState<ArchiveCandidate[] | null>(null)
  const [index, setIndex] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<string | null>(null)
  const candidate = choices?.[index]
  const acceptRef = useRef(onAccept)
  acceptRef.current = onAccept
  const stateRef = useRef(segment.state)
  stateRef.current = segment.state

  function cancel(): void {
    const token = active.current
    active.current = null
    if (token) void window.maytrail.cancelSnap(token)
  }
  const clear = useCallback(() => {
    cancel()
    setBusy(false)
    setChoices(null)
    setError('')
    onPreview(null)
  }, [onPreview])
  const search = useCallback(async () => {
    clear()
    const token = crypto.randomUUID()
    active.current = token
    setBusy(true)
    try {
      const found = await window.maytrail.findArchiveMatch({ routeId, segmentId: segment.id, geometry: segment.geometry, year, tolerance,
        reference: referenceRouteId === undefined ? undefined : { routeId: referenceRouteId, variantId: referenceVariantId } }, token)
      if (active.current !== token) return
      setIndex(0)
      setChoices(found)
      if (!mapPicking) {
        onPreview(found[0] ?? null)
        if (!found.length && stateRef.current !== 'not_matched') acceptRef.current(null)
      }
    } catch (reason) {
      if (active.current === token) setError(describeError(reason))
    } finally {
      if (active.current === token) {
        active.current = null
        setBusy(false)
      }
    }
  }, [clear, mapPicking, onPreview, routeId, segment.id, segment.geometry, tolerance, year, referenceRouteId, referenceVariantId])
  useEffect(() => {
    clear()
    if (mapPicking && available) void search()
    return () => { cancel(); onPreview(null) }
  }, [available, clear, mapPicking, onPreview, search])

  if (!source) return <p className="side-panel__note">Выберите соседний год. Для этого участка привязка к OSM отключена.</p>
  return <div className="archive-match">
    <label className="field">С чем сопоставить
      <select className="select" aria-label="С чем сопоставить" value={source.key}
        onChange={event => { clear(); setSource(event.target.value as MatchSource['key']) }}>
        {sources.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
      </select>
    </label>
    {choices === null && (busy
      ? <><p role="status">Ищем совпадения…</p><Button onClick={clear}>Отменить поиск</Button></>
      : <Button icon="search" disabled={saving} onClick={() => void search()}>{error ? 'Повторить поиск' : 'Найти совпадения'}</Button>)}
    {error && <p role="alert">{error}</p>}
    {choices?.length === 0 && <>
      <p role="status">В пределах {tolerance} м совпадений нет.</p>
      <Button onClick={clear}>Закрыть результат</Button>
    </>}
    {choices?.length && mapPicking ? <>
      <p className="side-panel__note" role="status">Наведите на выделенную линию и щёлкните, чтобы привязать участок. Esc — выйти.</p>
      {!saving && <SnapTargets choices={choices} geometryOf={referenceLine} onApply={onAccept} />}
    </> : null}
    {!mapPicking && choices && candidate && <>
      <label className="field">Совпадения ({choices.length})
        <select className="select" aria-label={`Совпадения (${choices.length})`} value={index} onChange={e => {
          const next = Number(e.target.value)
          setIndex(next)
          onPreview(choices[next])
        }}>{choices.map((c, i) => <option key={c.key} value={i}>{c.name} · {Math.round(c.deviationM)} м</option>)}</select>
      </label>
      <p className="side-panel__note">Пунктиром показан результат. Максимальное отклонение — {Math.round(candidate.deviationM)} м.</p>
      <p>Длина до и после · {Math.round(segment.lengthM)} → {Math.round(candidate.lengthM)} м</p>
      {candidate.partial && <p className="side-panel__note">Совпадает часть участка · {Math.round(candidate.fromM)}–{Math.round(candidate.toM)} м от начала.</p>}
      <div className="side-panel__actions">
        <Button disabled={saving} onClick={clear}>Отклонить</Button>
        <Button variant="primary" disabled={saving} onClick={() => { clear(); onAccept(candidate) }}>Принять</Button>
      </div>
    </>}
  </div>
}
