import { SURFACES, type Surface } from '@shared/model'
import { Icon } from '../../components/Icon'
import { useToasts } from '../../components/Toasts'
import { Button, IconButton, Toggle } from '../../components/ui'
import { formatDuration, formatKm } from '../../lib/format'
import { SURFACE_TITLE, type SegmentStats } from '../../lib/routeStats'

// Свойства участка (макеты E1, E7, E8): длина, время, покрытие, «не
// привязывать», привязка к тропам. Каркас: изменение свойств и поиск троп
// появятся вместе с ФТ-06 и ФТ-08.

interface SegmentPanelProps {
  segment: SegmentStats
  variantLetter: string
  snapToleranceM: number
  onClose: () => void
  canEditSurface: boolean
  onSurface: (surface?: Surface) => void
  onOpenSnapSettings: () => void
}

export function SegmentPanel({ segment, variantLetter, snapToleranceM, canEditSurface, onSurface, onClose, onOpenSnapSettings }: SegmentPanelProps) {
  const toasts = useToasts()
  const { state } = segment.segment
  const fragments = segment.reversed ? [...segment.segment.surfaces].reverse() : segment.segment.surfaces

  return (
    <section className="side-panel floating" aria-label="Свойства участка">
      <div className="side-panel__head">
        <div>
          <div className="section-label">
            Участок {String(segment.number).padStart(2, '0')} · вариант {variantLetter}
          </div>
          <h2 className="side-panel__title">
            {segment.fromLabel} → {segment.toLabel}
          </h2>
        </div>
        <IconButton icon="x" label="Закрыть" onClick={onClose} />
      </div>

      <div className="metric-row">
        <div>
          <div className="section-label">Длина</div>
          <div className="metric-row__value mono">{formatKm(segment.lengthM)} км</div>
        </div>
        <div>
          <div className="section-label">Время</div>
          <div className="metric-row__value mono">{formatDuration(segment.hours)}</div>
        </div>
      </div>

      <div className="side-panel__rows">
        <label className="prop-row">
          <span>Покрытие</span>
          <select
            className="select prop-row__control"
            disabled={!canEditSurface}
            value={segment.mixedSurface ? '' : segment.mainSurface}
            onChange={e => onSurface(e.target.value as Surface)}
          >
            {segment.mixedSurface && <option value="" disabled>Смешанное</option>}
            {SURFACES.map(surface => (
              <option key={surface} value={surface}>
                {SURFACE_TITLE[surface]}
                {surface === segment.mainSurface && !segment.mixedSurface ? ` · ${segment.surfaceSource}` : ''}
              </option>
            ))}
          </select>
        </label>
        {fragments.length > 0 && <ul className="surface-fragments">
          {fragments.map(f => {
            const from = segment.reversed ? segment.lengthM - f.toM : f.fromM
            const to = segment.reversed ? segment.lengthM - f.fromM : f.toM
            return <li key={f.id}>{Math.round(from)}–{Math.round(to)} м · {SURFACE_TITLE[f.surface]} · {f.source === 'manual' ? 'вручную' : 'OSM'}</li>
          })}
        </ul>}
        <Button small disabled={!canEditSurface} onClick={() => onSurface()}>Задать для части участка…</Button>
        <div className="prop-row">
          <span>Не привязывать</span>
          <Toggle
            checked={segment.segment.doNotSnap}
            label="Не привязывать"
            onChange={() => toasts.notImplemented('Не привязывать')}
          />
        </div>
      </div>

      {state === 'snapped' && (
        <div className="snap-box">
          <div className="snap-box__title">
            <Icon name="link" size={15} />
            Привязан к тропе
          </div>
          <p>Геометрия участка совпадает с дорогой или тропой OpenStreetMap.</p>
        </div>
      )}
      {state === 'snap_outdated' && (
        <div className="snap-box snap-box--warning">
          <div className="snap-box__title">
            <Icon name="alertTriangle" size={15} />
            Привязка устарела
          </div>
          <p>Узел участка сдвинут. Система предложит перепривязку — геометрия не изменится без подтверждения.</p>
          <Button small icon="magnet" onClick={() => toasts.notImplemented('Перепривязать участок')}>
            Перепривязать
          </Button>
        </div>
      )}
      {state === 'not_matched' && (
        <div className="snap-box snap-box--warning">
          <div className="snap-box__title">
            <Icon name="helpCircle" size={15} />
            Не сопоставлен
          </div>
          <p>Пары в пределах допуска не нашлось. Выровняйте участок ручным сдвигом в «Сравнении с архивом».</p>
        </div>
      )}
      {state === 'not_snapped' && (
        <div className="snap-box">
          <div className="snap-box__title">
            <Icon name="search" size={15} />
            Привязка к тропам
          </div>
          <p>
            Система предложит ближайшую дорогу или тропу OSM в пределах {snapToleranceM} м. Пунктир на карте —
            предпросмотр; геометрия не изменится без подтверждения.
          </p>
          <Button small icon="magnet" onClick={() => toasts.notImplemented('Привязать к тропам')}>
            Найти тропу рядом
          </Button>
          <button type="button" className="link-btn snap-box__link" onClick={onOpenSnapSettings}>
            Допуск можно изменить в настройках
            <Icon name="arrowRight" size={13} />
          </button>
        </div>
      )}
    </section>
  )
}
