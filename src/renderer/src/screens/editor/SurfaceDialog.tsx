import { useState } from 'react'
import { SURFACES, type Surface } from '@shared/model'
import { ActionDialog } from '../../components/ActionDialog'
import { SURFACE_TITLE, type SegmentStats } from '../../lib/routeStats'

interface Props {
  segment: SegmentStats
  whole?: Surface
  approved?: string
  onSave: (surface: Surface, range?: [number, number]) => Promise<void>
  onClose: () => void
}

export function SurfaceDialog({ segment, whole, approved, onSave, onClose }: Props) {
  const [surface, setSurface] = useState<Surface>(whole ?? segment.mainSurface)
  const [from, setFrom] = useState('0')
  const [to, setTo] = useState('')
  async function save(): Promise<void> {
    if (whole) return onSave(whole)
    const start = Number(from)
    const end = to === '' ? segment.lengthM : Number(to)
    if (!from.trim() || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end > segment.lengthM || start >= end) {
      throw new Error('Введите интервал внутри участка. Начало должно быть меньше конца.')
    }
    await onSave(surface, [start, end])
  }
  return <ActionDialog title={whole ? 'Изменить покрытие участка?' : 'Покрытие части участка'} submitLabel="Сохранить"
    onClose={onClose} onSubmit={save}>
    <div className="form-stack">
      {whole ? <p>{segment.fromLabel} → {segment.toLabel} · {SURFACE_TITLE[whole]}</p> : <>
        <p>Расстояние от узла «{segment.fromLabel}» по ходу варианта. Длина участка {segment.lengthM.toLocaleString('ru-RU', { maximumFractionDigits: 2 })} м.</p>
        <label className="field">От, м<input type="number" min="0" step="any" className="input" value={from} onChange={e => setFrom(e.target.value)} /></label>
        <label className="field">До, м<input type="number" min="0" step="any" className="input" placeholder="До конца участка" value={to} onChange={e => setTo(e.target.value)} /></label>
        <label className="field">Покрытие<select className="select" value={surface} onChange={e => setSurface(e.target.value as Surface)}>
          {SURFACES.map(s => <option key={s} value={s}>{SURFACE_TITLE[s]}</option>)}
        </select></label>
      </>}
      {approved && <p>При сохранении утверждённый вариант {approved} перейдёт в черновик.</p>}
    </div>
  </ActionDialog>
}
