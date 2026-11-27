import { useCallback, useEffect, useRef, useState } from 'react'
import type { ArchiveCandidate } from '@shared/archiveAlignment'
import type { SegmentDetails } from '@shared/ipc'
import type { Route } from '@shared/model'
import { Button } from '../../components/ui'
import { describeError } from '../../lib/format'

import { SnapTargets } from '../editor/SnapTargets'

const referenceLine = (candidate: ArchiveCandidate) => candidate.reference

interface Props {
  mapPicking: boolean
  segment: SegmentDetails
  route: Route
  year: number | null
  tolerance: number
  saving: boolean
  onPreview: (candidate: ArchiveCandidate | null) => void
  onAccept: (candidate: ArchiveCandidate | null) => void
}

export function ArchiveMatchPanel({ segment, route, year, tolerance, saving, mapPicking, onPreview, onAccept }: Props) {
  const osmAllowed = !route.doNotSnap && !segment.doNotSnap
  const [preferredSource, setSource] = useState<'year' | 'osm' | null>(null)
  const source = preferredSource ?? (year === null || (mapPicking && osmAllowed) ? 'osm' : 'year')
  const available = source === 'year' ? year !== null : osmAllowed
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
      const found = await window.maytrail.findArchiveMatch({ routeId: route.id, segmentId: segment.id,
        geometry: segment.geometry, year: source === 'year' ? year : null, tolerance }, token)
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
  }, [clear, mapPicking, onPreview, route.id, segment.id, segment.geometry, source, tolerance, year])
  useEffect(() => {
    clear()
    if (mapPicking && available) void search()
    return () => { cancel(); onPreview(null) }
  }, [available, clear, mapPicking, onPreview, search])

  if (year === null && !osmAllowed) return <p className="side-panel__note">Выберите соседний год. Для этого участка привязка к OSM отключена.</p>
  return <div className="archive-match">
    <label className="field">С чем сопоставить
      <select className="select" aria-label="С чем сопоставить" value={source} onChange={event => { clear(); setSource(event.target.value as 'year' | 'osm') }}>
        {year !== null && <option value="year">Маршруты {year} года</option>}
        {osmAllowed && <option value="osm">Тропы OpenStreetMap</option>}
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
