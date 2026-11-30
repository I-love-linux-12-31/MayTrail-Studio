import { useEffect, useMemo, useRef, useState } from 'react'
import type { ArchivePair } from '@shared/archiveAlignment'
import type { SegmentDetails } from '@shared/ipc'
import { Icon } from '../../components/Icon'
import { Button, IconButton } from '../../components/ui'
import { describeError, plural } from '../../lib/format'

// Поиск совпадений по всему архиву (ФТ-10, макет C2): пара выбранному участку
// в каждом архивном треке, ход поиска и подтверждение притягивания.

/** Пары короче этой доли участка не опережают остальные по отклонению. */
const SHORT_OVERLAP = 0.1

type SortKey = 'deviation' | 'overlap' | 'year'
type Compare = (a: ArchivePair, b: ArchivePair) => number

const byDeviation: Compare = (a, b) => a.meanDeviationM - b.meanDeviationM || b.overlap - a.overlap

const ORDER: Record<SortKey, Compare> = {
  // Несколько общих метров у старта почти всегда «точнее» настоящей пары.
  deviation: (a, b) => Number(a.overlap < SHORT_OVERLAP) - Number(b.overlap < SHORT_OVERLAP) || byDeviation(a, b),
  overlap: (a, b) => b.overlap - a.overlap || byDeviation(a, b),
  year: (a, b) => b.year - a.year || byDeviation(a, b)
}

interface Search {
  status: 'running' | 'done' | 'stopped' | 'failed'
  checked: number
  /** null — число треков ещё не известно. */
  total: number | null
  pairs: ArchivePair[]
  startedAt: number
  error: string
}

const starting = (): Search => ({ status: 'running', checked: 0, total: null, pairs: [], startedAt: Date.now(), error: '' })

function percent(overlap: number): string {
  if (overlap < 0.01) return '<1'
  return String(Math.round(overlap * 100))
}

interface Props {
  routeId: number
  /** Участок черновика; undefined — пока не выбран. */
  segment: SegmentDetails | undefined
  title: string
  tolerance: number
  saving: boolean
  onPreview: (pair: ArchivePair | null) => void
  onAccept: (pair: ArchivePair) => void
  /** Участок без пары помечается «не сопоставлен» — только у архивного трека. */
  marksUnmatched: boolean
  /** Поиск дошёл до конца и не нашёл ни одной пары. */
  onNoPairs: () => void
  onClose: () => void
}

export function ArchiveSearchPanel({ routeId, segment, title, tolerance, saving, marksUnmatched, onPreview, onAccept, onNoPairs, onClose }: Props) {
  const [search, setSearch] = useState<Search>(starting)
  const [sort, setSort] = useState<SortKey>('deviation')
  const [picked, setPicked] = useState<string | null>(null)
  const [run, setRun] = useState(0)
  /** Отменяет идущий или отложенный поиск. */
  const cancel = useRef(() => {})
  const noPairsRef = useRef(onNoPairs)
  noPairsRef.current = onNoPairs
  const segmentId = segment?.id
  const geometry = segment?.geometry

  // Новый участок, его новая линия или другой допуск — прежние пары недействительны.
  useEffect(() => {
    setSearch(starting())
    setPicked(null)
    if (segmentId === undefined || geometry === undefined) return
    const token = crypto.randomUUID()
    let active = true
    let total = 0
    // Задержка, чтобы перетаскивание ползунка допуска не запускало поиск на каждом шаге.
    const timer = setTimeout(() => {
      setSearch(starting())
      window.maytrail.searchWholeArchive({ routeId, segmentId, geometry, tolerance }, token, status => {
        if (!active) return
        total = status.total
        setSearch(s => ({ ...s, checked: status.checked, total, pairs: [...s.pairs, ...status.found] }))
      }).then(pairs => {
        if (!active) return
        setSearch(s => ({ ...s, status: 'done', pairs }))
        if (!pairs.length && total > 0) noPairsRef.current()
      }, (reason: unknown) => {
        if (active) setSearch(s => ({ ...s, status: 'failed', error: describeError(reason) }))
      })
    }, 250)
    cancel.current = () => {
      if (!active) return
      active = false
      clearTimeout(timer)
      void window.maytrail.cancelArchiveSearch(token)
    }
    return () => cancel.current()
  }, [routeId, segmentId, geometry, tolerance, run])

  const sorted = useMemo(() => [...search.pairs].sort(ORDER[sort]), [search.pairs, sort])
  // Пока пользователь не выбрал сам, выбрана верхняя строка.
  const selected = sorted.find(pair => pair.key === picked) ?? sorted[0] ?? null
  useEffect(() => {
    onPreview(selected)
  }, [selected, onPreview])
  useEffect(() => () => onPreview(null), [onPreview])

  function stop(): void {
    cancel.current()
    setSearch(s => ({ ...s, status: 'stopped' }))
  }

  const { status, checked, total, pairs } = search
  const running = status === 'running'
  const remainingS = running && total !== null && checked > 0
    ? Math.round((Date.now() - search.startedAt) / checked * (total - checked) / 1000)
    : 0
  const totalTracks = total === null ? '' : `${total} ${plural(total, 'трека', 'треков', 'треков')}`
  const statusText = status === 'stopped'
    ? (total === null ? 'Поиск остановлен' : `Остановлено: проверено ${checked} из ${totalTracks}`)
    : total === null ? 'Готовим поиск…'
      : total === 0 ? 'В архиве нет других треков для сравнения.'
        : `Проверено ${checked} из ${totalTracks}`

  return (
    <section className="side-panel floating archive-search" aria-label="Поиск по всему архиву">
      <div className="side-panel__head">
        <div>
          <div className="section-label">{title}</div>
          <div className="side-panel__title">Поиск по всему архиву</div>
        </div>
        <IconButton icon="x" label="Закрыть поиск" onClick={onClose} />
      </div>

      {segment === undefined ? (
        <p className="side-panel__note">Выберите участок в списке слева или на карте.</p>
      ) : <>
        {status === 'failed' ? <p className="text-danger" role="alert">{search.error}</p> : <div className="archive-search__progress">
          <div className="archive-search__status">
            {running && <Icon name="loader" size={14} className="spin" />}
            <span role="status">{statusText}</span>
            {remainingS > 0 && <span className="mono muted">≈ {remainingS} с</span>}
          </div>
          {total !== 0 && <progress className="snap-progress" aria-label="Проверено треков" max={total ?? undefined}
            value={total === null ? undefined : checked} />}
        </div>}

        {selected && <>
          <div className="archive-search__sort">
            <span>В пределах {tolerance} м</span>
            <select className="select" aria-label="Порядок пар" value={sort} onChange={event => setSort(event.target.value as SortKey)}>
              <option value="deviation">по отклонению</option>
              <option value="overlap">по перекрытию</option>
              <option value="year">по году</option>
            </select>
          </div>
          <div className="archive-search__list" role="radiogroup" aria-label={`Найденные пары: ${pairs.length}`}>
            {sorted.map(pair => (
              <label key={pair.key} className={`archive-search__pair${pair === selected ? ' archive-search__pair--selected' : ''}`}>
                <input type="radio" name="archive-pair" checked={pair === selected} onChange={() => setPicked(pair.key)} />
                <span className="mono archive-search__year">{pair.year}</span>
                <span className="archive-search__name">
                  <span title={pair.name}>{pair.name}</span>
                  <small>перекрытие {percent(pair.overlap)} %</small>
                </span>
                <span className="mono">Δ {Math.round(pair.meanDeviationM)} м</span>
              </label>
            ))}
          </div>
          <p className="side-panel__note">
            Наибольшее отклонение {Math.round(selected.deviationM)} м · длина {Math.round(segment.lengthM)} → {Math.round(selected.lengthM)} м
          </p>
          <p className="side-panel__note archive-search__legend">
            Ищем по участку, а не по году. Выбранная пара — пунктиром. Δ — среднее отклонение.
            {sort === 'deviation' && ' Пары короче 10 % участка — в конце.'}
          </p>
        </>}

        {status === 'done' && !selected && total !== 0 && (
          <p className="side-panel__note">
            В пределах {tolerance} м пар нет. {!marksUnmatched ? 'Сдвиньте участок вручную или увеличьте допуск.'
              : segment.state === 'snapped' ? 'Прежняя привязка участка сохранена.'
                : 'Участок помечен «не сопоставлен»: сдвиньте его вручную или увеличьте допуск.'}
          </p>
        )}

        <div className="side-panel__actions">
          {selected && <Button variant="primary" icon="magnet" disabled={saving} onClick={() => onAccept(selected)}>
            Притянуть к {selected.year}
          </Button>}
          {running ? <Button onClick={stop}>Остановить</Button>
            : status === 'done' ? <Button onClick={onClose}>{selected ? 'Отклонить' : 'Закрыть'}</Button>
              : <Button onClick={() => setRun(value => value + 1)}>Искать снова</Button>}
        </div>
      </>}
    </section>
  )
}
