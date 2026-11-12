import { useState } from 'react'
import { useToasts } from '../../components/Toasts'
import { Button, Modal, Toggle } from '../../components/ui'

// R2 · Новый маршрут. Каркас: форма по макету; создание маршрута появится
// вместе с редактором (ФТ-02–ФТ-04).

type RouteBase = 'empty' | 'copy' | 'archive'

const BASES: { id: RouteBase; title: string; hint: string }[] = [
  { id: 'empty', title: 'Пустой маршрут', hint: 'Нарисуете первый вариант с нуля' },
  { id: 'copy', title: 'Копия существующего', hint: 'Все варианты и узлы; статусы станут «черновик»' },
  { id: 'archive', title: 'Из архивного трека', hint: 'Трек станет вариантом A; узлы расставите сами' }
]

export function NewRouteDialog({ onClose }: { onClose: () => void }) {
  const toasts = useToasts()
  const nextYear = new Date().getFullYear() + 1
  const [name, setName] = useState(`Майская прогулка ${nextYear}`)
  const [year, setYear] = useState(String(nextYear))
  const [base, setBase] = useState<RouteBase>('empty')
  const [doNotSnap, setDoNotSnap] = useState(false)

  return (
    <Modal
      title="Новый маршрут"
      description="Маршрут — набор вариантов с общими узлами. Варианты добавите в редакторе."
      onClose={onClose}
      width={480}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button variant="primary" onClick={() => toasts.notImplemented('Создать маршрут')}>
            Создать маршрут
          </Button>
        </>
      }
    >
      <div className="form-stack">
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
              <label key={item.id} className={`choice${base === item.id ? ' choice--active' : ''}`}>
                <input type="radio" name="route-base" checked={base === item.id} onChange={() => setBase(item.id)} />
                <span>
                  <span className="choice__title">{item.title}</span>
                  <span className="choice__hint">{item.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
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
