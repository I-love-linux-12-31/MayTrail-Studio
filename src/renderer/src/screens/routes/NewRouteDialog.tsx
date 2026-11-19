import { useState } from 'react'
import type { Route } from '@shared/model'
import { describeError } from '../../lib/format'
import { Button, Modal, Toggle } from '../../components/ui'

type RouteBase = 'empty' | 'copy' | 'archive'

const BASES: { id: RouteBase; title: string; hint: string }[] = [
  { id: 'empty', title: 'Пустой маршрут', hint: 'Нарисуете первый вариант с нуля' },
  { id: 'copy', title: 'Копия существующего', hint: 'Все варианты и узлы; статусы станут «черновик»' },
  { id: 'archive', title: 'Из архивного трека', hint: 'Трек станет вариантом A; узлы расставите сами' }
]

export function NewRouteDialog({ sources, archive, initialSource, onCreated, onClose }: {
  sources: Route[]; archive: Route[]; initialSource?: Route; onCreated: (id: number) => void; onClose: () => void
}) {
  const nextYear = new Date().getFullYear() + 1
  const [name, setName] = useState(initialSource ? `${initialSource.name} (копия)` : `Майская прогулка ${nextYear}`)
  const [year, setYear] = useState(String(initialSource?.year ?? nextYear))
  const [base, setBase] = useState<RouteBase>(initialSource ? 'copy' : 'empty')
  const [sourceId, setSourceId] = useState(initialSource?.id ?? sources[0]?.id)
  const [archiveId, setArchiveId] = useState(archive[0]?.id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [doNotSnap, setDoNotSnap] = useState(initialSource?.doNotSnap ?? false)

  const valid = name.trim() !== '' && Number(year) >= 1900 && Number(year) <= 2100 && (base === 'empty' || (base === 'archive' ? archiveId : sourceId) !== undefined)
  async function submit(): Promise<void> {
    if (!valid || busy) return
    setBusy(true)
    setError(null)
    try {
      const id = await window.maytrail.createEmptyRoute({ name, year: Number(year), doNotSnap, copyFrom: base === 'copy' ? sourceId : undefined, archiveFrom: base === 'archive' ? archiveId : undefined })
      onCreated(id)
    } catch (reason) {
      setError(describeError(reason))
      setBusy(false)
    }
  }

  return (
    <Modal
      title="Новый маршрут"
      description="Маршрут — набор вариантов с общими узлами. Варианты добавите в редакторе."
      onClose={onClose}
      dismissible={!busy}
      width={480}
      footer={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Отмена
          </Button>
          <Button variant="primary" disabled={!valid || busy} onClick={() => void submit()}>
            Создать маршрут
          </Button>
        </>
      }
    >
      <div className="form-stack">
        {error && <p role="alert">{error}</p>}
        <label className="field">
          <span className="field__label">Название</span>
          <input className="input" value={name} onChange={event => setName(event.target.value)} />
        </label>
        <div className="form-row">
          <label className="field form-row__narrow">
            <span className="field__label">Год</span>
            <input
              className="input"
              inputMode="numeric"
              value={year}
              onChange={event => setYear(event.target.value.replace(/\D/g, '').slice(0, 4))}
            />
          </label>
          <label className="field form-row__wide">
            <span className="field__label">Район</span>
            <select className="select" defaultValue="ekb">
              <option value="ekb">Екатеринбург и окрестности</option>
            </select>
          </label>
        </div>
        <div className="field">
          <span className="field__label">Основа</span>
          <div className="choice-list" role="radiogroup" aria-label="Основа маршрута">
            {BASES.map(item => (
              <label key={item.id} className={`choice${item.id === base ? ' choice--active' : ''}`}>
                <input type="radio" name="route-base" checked={item.id === base} disabled={(item.id === 'archive' && !archive.length) || (item.id === 'copy' && !sources.length)} onChange={() => { setBase(item.id); if (item.id === 'copy') setDoNotSnap(sources.find(r => r.id === sourceId)?.doNotSnap ?? false) }} />
                <span>
                  <span className="choice__title">{item.title}</span>
                  <span className="choice__hint">{item.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
        {base === 'archive' && <label className="field">Архивный трек
          <select className="select" value={archiveId} onChange={e => setArchiveId(Number(e.target.value))}>
            {archive.map(r => <option key={r.id} value={r.id}>{r.year} · {r.name}</option>)}
          </select>
        </label>}
        {base === 'copy' && <label className="field">Исходный маршрут
          <select className="select" value={sourceId} onChange={event => {
            const id = Number(event.target.value)
            setSourceId(id)
            setDoNotSnap(sources.find(r => r.id === id)?.doNotSnap ?? false)
          }}>
            {sources.map(r => <option key={r.id} value={r.id}>{r.name} · {r.year}</option>)}
          </select>
        </label>}
        <div className="setting-inline">
          <div>
            <div className="setting-inline__title">Не привязывать к тропам</div>
            <div className="setting-inline__hint">Для всего маршрута. Можно менять для отдельных участков.</div>
          </div>
          <Toggle checked={doNotSnap} onChange={setDoNotSnap} label="Не привязывать к тропам" />
        </div>
      </div>
    </Modal>
  )
}
