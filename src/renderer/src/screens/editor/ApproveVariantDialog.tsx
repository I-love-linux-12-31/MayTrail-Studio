import { Icon } from '../../components/Icon'
import type { VariantLayer } from '../../components/MapLayers'
import { ActionDialog } from '../../components/ActionDialog'
import { Callout, LineSwatch, StatusPill } from '../../components/ui'
import { formatDuration, formatRouteKm } from '../../lib/format'

interface ApproveVariantDialogProps {
  target: VariantLayer
  current: VariantLayer | undefined
  onApprove: () => Promise<void>
  onClose: () => void
}

export function ApproveVariantDialog({ target, current, onApprove, onClose }: ApproveVariantDialogProps) {
  return (
    <ActionDialog title={`Утвердить вариант ${target.stats.letter}?`} submitLabel={`Утвердить ${target.stats.letter}`}
      onSubmit={onApprove} onClose={onClose}>
      <div className="form-stack">
        <p className="muted">
          Утверждённый вариант на маршрут может быть только один.
          {current !== undefined ? ' Сейчас утверждён другой вариант.' : ''}
        </p>
        <div className="check-list">
          {current !== undefined && <TransitionRow layer={current} to="draft" />}
          <TransitionRow layer={target} to="approved" />
        </div>
        <Callout>
          Файл, выгруженный ранее для участников, не изменится. Не забудьте экспортировать новый утверждённый
          вариант.
        </Callout>
      </div>
    </ActionDialog>
  )
}

function TransitionRow({ layer, to }: { layer: VariantLayer; to: 'draft' | 'approved' }) {
  return (
    <div className="check-list__row">
      <LineSwatch color={layer.color} />
      <span className="variant-row__letter">{layer.stats.letter}</span>
      <span className="check-list__name">
        {layer.stats.title}
        <span className="check-list__sub mono">
          {formatRouteKm(layer.stats.lengthM)} км · {formatDuration(layer.stats.hours)}
        </span>
      </span>
      <StatusPill status={layer.stats.variant.status} />
      <Icon name="arrowRight" size={14} className="muted" />
      <StatusPill status={to} />
    </div>
  )
}
