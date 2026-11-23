import { useState } from 'react'
import type { VariantLayer } from '../../components/MapLayers'
import { Button, LineSwatch, Modal } from '../../components/ui'

interface Props {
  variants: VariantLayer[]
  initialIds: number[]
  onCompare: (ids: number[]) => void
  onClose: () => void
}

export function CompareVariantsDialog({ variants, initialIds, onCompare, onClose }: Props) {
  const [selected, setSelected] = useState(initialIds)
  return (
    <Modal title="Сравнить варианты" onClose={onClose} footer={<>
      <Button variant="ghost" onClick={onClose}>Отмена</Button>
      <Button variant="primary" icon="gitCompare" disabled={selected.length < 2} onClick={() => onCompare(selected)}>
        Сравнить
      </Button>
    </>}>
      <div className="form-stack">
        <p className="muted">Выберите два или более вариантов.</p>
        <div className="check-list">
          {variants.map(({ stats, color }) => (
            <label className="check-list__row" key={stats.variant.id}>
              <input type="checkbox" checked={selected.includes(stats.variant.id)}
                onChange={e => {
                  const checked = e.target.checked
                  setSelected(ids => checked ? [...ids, stats.variant.id] : ids.filter(id => id !== stats.variant.id))
                }} />
              <LineSwatch color={color} />
              <span className="variant-row__letter">{stats.letter}</span>
              <span className="check-list__name">{stats.title}</span>
            </label>
          ))}
        </div>
      </div>
    </Modal>
  )
}
