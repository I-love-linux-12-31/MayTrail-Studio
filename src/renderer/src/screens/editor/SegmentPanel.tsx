import { SURFACES } from '@shared/model'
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
  onOpenSnapSettings: () => void
}

export function SegmentPanel({ segment, variantLetter, snapToleranceM, onClose, onOpenSnapSettings }: SegmentPanelProps) {
  const toasts = useToasts()
  const { state } = segment.segment
  const source = segment.manualSurface ? 'вручную' : 'из OSM'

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
            value={segment.mainSurface}
            onChange={() => toasts.notImplemented('Покрытие участка')}
          >
            {SURFACES.map(surface => (
              <option key={surface} value={surface}>
                {SURFACE_TITLE[surface]}
                {surface === segment.mainSurface && surface !== 'unknown' ? ` · ${source}` : ''}
              </option>
            ))}
          </select>
        </label>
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
