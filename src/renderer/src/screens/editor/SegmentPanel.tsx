import { SURFACES, type Surface } from '@shared/model'
import { Icon } from '../../components/Icon'
import { snapCandidateMetrics, type SnapCandidate, type SnapProgress } from '@shared/osm'
import { Button, IconButton, Toggle } from '../../components/ui'
import { formatDuration, formatRouteKm } from '../../lib/format'
import { SURFACE_TITLE, type SegmentStats } from '@shared/routeStats'


interface SegmentPanelProps {
  approvalWarning?: string
  canEditGeometry: boolean
  routeDoNotSnap: boolean
  loading: Partial<SnapProgress> | null
  error: string | null
  choices: SnapCandidate[] | null
  preview: SnapCandidate | null
  onChoose: (index: number) => void
  onSearch: () => void
  onCancel: () => void
  onApply: () => void
  onSkip: (value: boolean) => void
  segment: SegmentStats
  variantLetter: string
  snapToleranceM: number
  onClose: () => void
  canEditSurface: boolean
  onSurface: (surface?: Surface) => void
  onOpenSnapSettings: () => void
}

export function SegmentPanel({ approvalWarning, segment, variantLetter, snapToleranceM, canEditSurface, onSurface, onClose, onOpenSnapSettings, canEditGeometry, routeDoNotSnap, loading, error, choices, preview, onChoose, onSearch, onCancel, onApply, onSkip }: SegmentPanelProps) {
  const excluded = routeDoNotSnap || segment.segment.doNotSnap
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
          <div className="metric-row__value mono">{formatRouteKm(segment.lengthM)} км</div>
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
            checked={excluded} disabled={!canEditGeometry || routeDoNotSnap}
            label="Не привязывать"
            onChange={onSkip}
          />
        </div>
      </div>

      <div className="snap-box">
        <div className="snap-box__title"><Icon name="magnet" size={15} />
          {loading || error ? 'Поиск тропы' : state === 'snapped' ? 'Привязан к тропе' : state === 'snap_outdated' ? 'Привязка устарела' : 'Привязка к тропам'}
        </div>
        {excluded ? <p>{routeDoNotSnap ? 'Привязка отключена у маршрута.' : 'Привязка отключена у участка.'}</p> : <>
          {loading ? <>
            <span role="status">
              {loading.retrying ? 'Серверы временно недоступны. Повторяем запрос…'
                : loading.total ? 'Получаем тропы для участка…' : 'Ищем тропы рядом…'}
              {!loading.retrying && loading.total !== undefined && loading.total > 1 && ` · ${loading.completed} из ${loading.total}`}
            </span>
            <progress className="snap-progress" aria-label="Загрузка троп" max={loading.total} value={loading.completed || undefined} />
            <Button small onClick={onCancel}>Отмена</Button>
          </> : error ? <>
            <p role="alert" className="text-danger">{error}</p>
            {state === 'snapped' && <p>Предыдущая привязка сохранена.</p>}
            <Button small disabled={!canEditGeometry} onClick={onSearch}>Повторить поиск</Button>
          </> : choices === null ? <Button small disabled={!canEditGeometry} onClick={onSearch}>
            {state === 'snap_outdated' ? 'Перепривязать' : 'Найти тропу рядом'}
          </Button> : <>
            {choices.length === 0 && <p>Тропа рядом не найдена. Можно включить «Не привязывать» для этого участка.</p>}
            {choices.map((choice, index) => <label className="check-row" key={choice.osmId}>
              <input type="radio" name="snap-choice" checked={preview === choice} onChange={() => onChoose(index)} />
              {snapCandidateMetrics(choice)}
            </label>)}
            {preview && <p>{preview.partial ? 'Совпала часть участка. Остальное сохранится без привязки.' : 'Пунктиром показан предложенный путь.'}
              {' '}Длина: {Math.round(segment.lengthM)} → {Math.round(preview.lengthM)} м.</p>}
            {preview && approvalWarning && <p>{approvalWarning}</p>}
            {preview && <Button small variant="primary" disabled={!canEditGeometry} onClick={onApply}>Применить привязку</Button>}
            <Button small onClick={onCancel}>Отмена</Button>
          </>}
          <button type="button" className="link-btn snap-box__link" onClick={onOpenSnapSettings}>Допуск {snapToleranceM} м · Настройки</button>
        </>}
      </div>
    </section>
  )
}
