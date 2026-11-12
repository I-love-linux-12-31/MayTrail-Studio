import type { MouseEvent } from 'react'
import { SURFACES, type SegmentState } from '@shared/model'
import type { RouteDetails } from '@shared/ipc'
import { Icon, type IconName } from '../../components/Icon'
import type { VariantLayer } from '../../components/MapLayers'
import { Button, EmptyState, IconButton, LineSwatch, StatusPill } from '../../components/ui'
import { formatDuration, formatKm, formatUpdatedAt } from '../../lib/format'
import { SURFACE_SHORT, type SegmentStats, type VariantStats } from '../../lib/routeStats'

// Левая панель редактора (макеты E1–E11): маршрут, варианты, участки активного
// варианта, итог по длине и времени.

interface EditorSidebarProps {
  details: RouteDetails | null
  variants: VariantLayer[]
  active: VariantStats | null
  selectedSegmentId: number | null
  online: boolean
  onBack: () => void
  onRouteMenu: (element: HTMLElement) => void
  onAddVariant: () => void
  onActivateVariant: (variantId: number) => void
  onToggleVariant: (variantId: number) => void
  onVariantMenu: (variantId: number, x: number, y: number) => void
  onSelectSegment: (segmentId: number) => void
  onSegmentMenu: (segmentId: number, x: number, y: number) => void
  onOpenStats: () => void
}

const STATE_ICON: Record<SegmentState, { icon: IconName; title: string; tone: string } | null> = {
  snapped: { icon: 'link', title: 'Привязан к тропе', tone: 'muted' },
  not_snapped: null,
  snap_outdated: { icon: 'alertTriangle', title: 'Привязка устарела', tone: 'text-warn' },
  not_matched: { icon: 'helpCircle', title: 'Не сопоставлен', tone: 'text-warn' }
}

export function EditorSidebar(props: EditorSidebarProps) {
  const { details, variants, active, selectedSegmentId, online } = props

  return (
    <aside className="editor-sidebar floating">
      <div className="editor-sidebar__head">
        <IconButton icon="chevronLeft" label="К списку маршрутов" onClick={props.onBack} />
        <div className="editor-sidebar__route">
          <div className="editor-sidebar__name" title={details?.route.name}>
            {details?.route.name ?? 'Загрузка…'}
          </div>
          <div className={`editor-sidebar__status${online ? '' : ' text-warn'}`}>
            {details !== null ? `Изменён ${formatUpdatedAt(details.route.updatedAt)}` : ''}
            {!online && ' · нет сети'}
          </div>
        </div>
        <IconButton
          icon="moreHorizontal"
          label="Меню маршрута"
          onClick={event => props.onRouteMenu(event.currentTarget)}
        />
      </div>

      <div className="editor-sidebar__scroll">
        <div className="sidebar-section">
          <div className="sidebar-section__head">
            <span className="section-label">Варианты</span>
            <button type="button" className="link-btn" onClick={props.onAddVariant}>
              <Icon name="plus" size={14} />
              Вариант
            </button>
          </div>
          {details !== null && variants.length === 0 && (
            <EmptyState icon="route">Вариантов пока нет. Нарисуйте первый инструментом «Линия».</EmptyState>
          )}
          {variants.map(layer => {
            const { variant } = layer.stats
            const isActive = active?.variant.id === variant.id
            return (
              <div
                key={variant.id}
                role="button"
                tabIndex={0}
                className={`variant-row${isActive ? ' variant-row--active' : ''}${layer.hidden ? ' variant-row--hidden' : ''}`}
                onClick={() => props.onActivateVariant(variant.id)}
                onKeyDown={event => {
                  if (event.key === 'Enter') props.onActivateVariant(variant.id)
                }}
                onContextMenu={(event: MouseEvent) => {
                  event.preventDefault()
                  props.onVariantMenu(variant.id, event.clientX, event.clientY)
                }}
              >
                <LineSwatch color={layer.color} />
                <span className="variant-row__letter">{layer.stats.letter}</span>
                <span className="variant-row__name">{layer.stats.title}</span>
                <StatusPill status={variant.status} />
                <span className="variant-row__length mono">{formatKm(layer.stats.lengthM)}</span>
                <button
                  type="button"
                  className="variant-row__eye"
                  aria-label={layer.hidden ? 'Показать на карте' : 'Скрыть на карте'}
                  title={layer.hidden ? 'Показать на карте' : 'Скрыть на карте'}
                  onClick={event => {
                    event.stopPropagation()
                    props.onToggleVariant(variant.id)
                  }}
                >
                  <Icon name={layer.hidden ? 'eyeOff' : 'eye'} size={15} />
                </button>
              </div>
            )
          })}
        </div>

        {active !== null && (
          <div className="sidebar-section">
            <div className="sidebar-section__head">
              <span className="section-label">Участки · вариант {active.letter}</span>
              <span className="section-label">км</span>
            </div>
            {active.segments.length === 0 && <p className="muted">В варианте нет участков.</p>}
            {active.segments.map(segment => (
              <SegmentRow
                key={segment.segment.id}
                segment={segment}
                selected={segment.segment.id === selectedSegmentId}
                onSelect={() => props.onSelectSegment(segment.segment.id)}
                onMenu={(x, y) => props.onSegmentMenu(segment.segment.id, x, y)}
              />
            ))}
          </div>
        )}
      </div>

      {active !== null && (
        <div className="editor-sidebar__totals">
          <div className="totals-row">
            <div>
              <div className="section-label">Итого · {active.letter}</div>
              <div className="totals-row__value mono">{formatKm(active.lengthM)} км</div>
            </div>
            <div className="totals-row__right">
              <div className="section-label">В пути</div>
              <div className="totals-row__value mono">{formatDuration(active.hours)}</div>
            </div>
          </div>
          <SurfaceBar stats={active} />
          <div className="surface-legend">
            {SURFACES.map(surface => (
              <span key={surface}>
                {SURFACE_SHORT[surface]} <span className="mono">{formatKm(active.meters[surface])}</span>
              </span>
            ))}
          </div>
          <Button block icon="barChart" onClick={props.onOpenStats}>
            Статистика и время до узлов
          </Button>
        </div>
      )}
    </aside>
  )
}

function SegmentRow({
  segment,
  selected,
  onSelect,
  onMenu
}: {
  segment: SegmentStats
  selected: boolean
  onSelect: () => void
  onMenu: (x: number, y: number) => void
}) {
  const state = STATE_ICON[segment.segment.state]
  return (
    <button
      type="button"
      className={`segment-row${selected ? ' segment-row--selected' : ''}`}
      onClick={onSelect}
      onContextMenu={event => {
        event.preventDefault()
        onMenu(event.clientX, event.clientY)
      }}
    >
      <span className="segment-row__number mono">{String(segment.number).padStart(2, '0')}</span>
      <span className="segment-row__name">
        {segment.fromLabel} → {segment.toLabel}
      </span>
      <span className="segment-row__surface">{SURFACE_SHORT[segment.mainSurface]}</span>
      <span className="segment-row__length mono">{formatKm(segment.lengthM)}</span>
      <span className={`segment-row__state ${state?.tone ?? ''}`} title={state?.title ?? 'Без привязки'}>
        {state !== null ? <Icon name={state.icon} size={14} /> : <Icon name="unlink" size={14} className="faint" />}
      </span>
    </button>
  )
}

/** Полоса протяжённости по типам покрытия (макеты E1, E10). */
export function SurfaceBar({ stats }: { stats: VariantStats }) {
  const total = stats.lengthM
  return (
    <div className="surface-bar" aria-hidden="true">
      {total > 0 &&
        SURFACES.map(surface =>
          stats.meters[surface] > 0 ? (
            <span
              key={surface}
              className={`surface-bar__part surface-bar__part--${surface}`}
              style={{ width: `${(stats.meters[surface] / total) * 100}%` }}
            />
          ) : null
        )}
    </div>
  )
}
