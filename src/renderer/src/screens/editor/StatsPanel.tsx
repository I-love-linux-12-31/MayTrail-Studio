import { SURFACES } from '@shared/model'
import { Icon } from '../../components/Icon'
import type { VariantLayer } from '../../components/MapLayers'
import { useToasts } from '../../components/Toasts'
import { Button, IconButton, LineSwatch } from '../../components/ui'
import { formatDuration, formatKm, formatRouteKm, formatSpeed } from '../../lib/format'
import { SURFACE_SHORT, SURFACE_TITLE, hoursFor, type Speeds, type VariantStats } from '@shared/routeStats'
import { SurfaceBar } from './EditorSidebar'

// Панель статистики (ФТ-07, ФТ-08; макеты E10 и E11): длины, покрытие, время
// до узлов по выбранному варианту и сравнение всех вариантов.

export type StatsTab = 'variant' | 'compare'

interface StatsPanelProps {
  differences: boolean
  onChooseVariants?: () => void
  onToggleDifferences: () => void
  tab: StatsTab
  onTab: (tab: StatsTab) => void
  active: VariantStats
  variants: VariantLayer[]
  speeds: Speeds
  onClose: () => void
  onEditSpeeds: () => void
}

export function StatsPanel({ tab, onTab, active, variants, speeds, differences, onChooseVariants, onToggleDifferences, onClose, onEditSpeeds }: StatsPanelProps) {
  const letters = variants.length > 4 ? `(${variants.length})` : variants.map(layer => layer.stats.letter).join(' · ')
  return (
    <section className="side-panel side-panel--wide floating" aria-label="Статистика">
      <div className="side-panel__head">
        <h2 className="side-panel__title side-panel__title--large">Статистика</h2>
        {onChooseVariants && <IconButton icon="gitCompare" label="Выбрать варианты для сравнения" onClick={onChooseVariants} />}
        <IconButton icon="x" label="Закрыть" onClick={onClose} />
      </div>
      <div className="segmented">
        <button
          type="button"
          className={`segmented__item${tab === 'variant' ? ' segmented__item--active' : ''}`}
          onClick={() => onTab('variant')}
        >
          <Icon name="route" size={14} />
          Вариант {active.letter}
        </button>
        <button
          type="button"
          className={`segmented__item${tab === 'compare' ? ' segmented__item--active' : ''}`}
          onClick={() => onTab('compare')}
          disabled={variants.length < 2}
          title={variants.length < 2 ? 'Нужно хотя бы два варианта' : undefined}
        >
          <Icon name="gitCompare" size={14} />
          Сравнение {variants.length >= 2 ? letters : ''}
        </button>
      </div>
      {tab === 'variant' || variants.length < 2 ? (
        <VariantStatsView stats={active} speeds={speeds} onEditSpeeds={onEditSpeeds} />
      ) : (
        <CompareView variants={variants} differences={differences} onToggle={onToggleDifferences} />
      )}
    </section>
  )
}

function VariantStatsView({ stats, speeds, onEditSpeeds }: { stats: VariantStats; speeds: Speeds; onEditSpeeds: () => void }) {
  const toasts = useToasts()
  const intermediateNodes = Math.max(0, stats.nodes.length - 2)

  function copyTable(): void {
    const rows = [
      ['Тип', 'км', '%', 'км/ч', 'время'],
      ...SURFACES.map(surface => [
        SURFACE_TITLE[surface],
        formatKm(stats.meters[surface]),
        percent(stats.meters[surface], stats.lengthM),
        formatSpeed(speeds[surface]),
        formatDuration(hoursFor({ ...zeroMeters(), [surface]: stats.meters[surface] }, speeds))
      ]),
      [],
      ['Узел', 'км', 'время'],
      ...stats.nodes.map(node => [node.label, formatKm(node.distanceM), formatDuration(node.hours)])
    ]
    void copyText(rows.map(row => row.join('\t')).join('\n'), toasts.show)
  }

  return (
    <>
      <div className="metric-row metric-row--four">
        <Metric label="Длина" value={`${formatRouteKm(stats.lengthM)} км`} />
        <Metric label="В пути" value={formatDuration(stats.hours)} />
        <Metric label="Узлов" value={String(intermediateNodes)} />
        <Metric label="Участков" value={String(stats.segments.length)} />
      </div>

      <div className="stats-block">
        <div className="section-label">По типам покрытия</div>
        <SurfaceBar stats={stats} />
        <table className="stats-table">
          <thead>
            <tr>
              <th>Тип</th>
              <th>км</th>
              <th>%</th>
              <th>км/ч</th>
              <th>время</th>
            </tr>
          </thead>
          <tbody>
            {SURFACES.map(surface => (
              <tr key={surface}>
                <td>
                  <span className={`legend-square legend-square--${surface}`} />
                  {SURFACE_TITLE[surface]}
                </td>
                <td className="mono">{formatKm(stats.meters[surface])}</td>
                <td className="mono">{percent(stats.meters[surface], stats.lengthM)}</td>
                <td className="mono">{formatSpeed(speeds[surface])}</td>
                <td className="mono">{formatDuration(hoursFor({ ...zeroMeters(), [surface]: stats.meters[surface] }, speeds))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="stats-block stats-block--grow">
        <div className="section-label">Время от старта до узлов</div>
        {stats.nodes.map(node => (
          <div key={`${node.nodeId}-${node.label}`} className="node-time">
            <span className="node-time__label">{node.label}</span>
            <span className="node-time__bar">
              <span style={{ width: `${stats.lengthM > 0 ? (node.distanceM / stats.lengthM) * 100 : 0}%` }} />
            </span>
            <span className="node-time__km mono">{formatKm(node.distanceM)}</span>
            <span className="node-time__time mono">{formatDuration(node.hours)}</span>
          </div>
        ))}
      </div>

      <div className="side-panel__footer">
        <p className="side-panel__note">
          <Icon name="gauge" size={14} />
          Скорости:{' '}
          {SURFACES.map(surface => `${SURFACE_SHORT[surface]} ${formatSpeed(speeds[surface])}`).join(' · ')} км/ч
        </p>
        <div className="side-panel__actions">
          <Button icon="sliders" onClick={onEditSpeeds}>
            Изменить скорости
          </Button>
          <Button icon="copy" onClick={copyTable}>
            Копировать таблицу
          </Button>
        </div>
      </div>
    </>
  )
}

function CompareView({ variants, differences, onToggle }: { variants: VariantLayer[]; differences: boolean; onToggle: () => void }) {
  const toasts = useToasts()
  const rows: { label: string; values: string[]; warn?: (index: number) => boolean }[] = [
    { label: 'Длина, км', values: variants.map(layer => formatRouteKm(layer.stats.lengthM)) },
    { label: 'Время в пути', values: variants.map(layer => formatDuration(layer.stats.hours)) },
    ...SURFACES.map(surface => ({
      label: `${SURFACE_TITLE[surface]}, км`,
      values: variants.map(layer => formatKm(layer.stats.meters[surface]))
    })),
    {
      label: 'Вне троп, км',
      values: variants.map(layer => formatKm(layer.stats.offTrailM)),
      warn: index => variants[index].stats.offTrailM > 0
    },
    { label: 'Узлы', values: variants.map(layer => String(Math.max(0, layer.stats.nodes.length - 2))) },
    {
      label: 'Устаревшая привязка',
      values: variants.map(layer => (layer.stats.outdatedCount > 0 ? `${layer.stats.outdatedCount} уч.` : '—')),
      warn: index => variants[index].stats.outdatedCount > 0
    }
  ]

  // Общие участки — входят во все варианты: правка видна сразу везде (ФТ-04).
  const shared = variants[0].stats.segments.filter(segment =>
    variants.every(layer => layer.stats.variant.segmentIds.includes(segment.segment.id))
  )

  function copy(): void {
    const header = ['', ...variants.map(layer => `${layer.stats.letter} ${layer.stats.title}`)]
    const lines = [header, ...rows.map(row => [row.label, ...row.values])]
    void copyText(lines.map(line => line.join('\t')).join('\n'), toasts.show)
  }

  return (
    <>
      <div className="stats-block stats-block--grow">
        <div className="compare-table-scroll">
          <table className="stats-table stats-table--compare">
            <thead>
              <tr>
                <th />
                {variants.map(layer => (
                  <th key={layer.stats.variant.id}>
                    <div className="compare-head">
                      <span>
                        <LineSwatch color={layer.color} /> {layer.stats.letter}
                      </span>
                      <span className="compare-head__name">{layer.stats.title}</span>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.label}>
                  <td>{row.label}</td>
                  {row.values.map((value, index) => (
                    <td key={index} className={`mono${row.warn?.(index) ? ' text-warn' : ''}`}>
                      {value}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {shared.length > 0 && (
          <p className="side-panel__note">
            <Icon name="info" size={14} />
            Общие участки ({shared.map(segment => `${segment.fromLabel} → ${segment.toLabel}`).join(', ')}) одинаковы
            во всех выбранных вариантах.
          </p>
        )}
      </div>
      <div className="side-panel__footer">
        <div className="side-panel__actions">
          <Button icon="eye" aria-pressed={differences} onClick={onToggle}>
            {differences ? 'Убрать подсветку различий' : 'Показать различия на карте'}
          </Button>
          <Button icon="copy" onClick={copy}>
            Копировать
          </Button>
        </div>
      </div>
    </>
  )
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="section-label">{label}</div>
      <div className="metric-row__value mono">{value}</div>
    </div>
  )
}

function percent(part: number, total: number): string {
  return total > 0 ? String(Math.round((part / total) * 100)) : '0'
}

function zeroMeters() {
  return { asphalt: 0, ground: 0, trail: 0, unknown: 0 }
}

async function copyText(text: string, show: (options: { kind: 'success' | 'error'; text: string }) => void): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    show({ kind: 'success', text: 'Таблица скопирована — вставьте её в Excel или письмо' })
  } catch {
    show({ kind: 'error', text: 'Не удалось скопировать таблицу' })
  }
}
