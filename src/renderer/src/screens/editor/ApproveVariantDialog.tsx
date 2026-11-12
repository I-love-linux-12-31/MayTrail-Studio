import { Icon } from '../../components/Icon'
import type { VariantLayer } from '../../components/MapLayers'
import { useToasts } from '../../components/Toasts'
import { Button, Callout, LineSwatch, Modal, StatusPill } from '../../components/ui'
import { formatDuration, formatKm } from '../../lib/format'

// E5 · Утверждение варианта (ФТ-05): утверждённый вариант на маршрут один,
// прежний после подтверждения становится черновиком. Каркас: само утверждение
// появится вместе с правкой маршрута.

interface ApproveVariantDialogProps {
  target: VariantLayer
  current: VariantLayer | undefined
  onClose: () => void
}

export function ApproveVariantDialog({ target, current, onClose }: ApproveVariantDialogProps) {
  const toasts = useToasts()
  return (
    <Modal
      title={`Утвердить вариант ${target.stats.letter}?`}
      onClose={onClose}
      width={480}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Отмена
          </Button>
          <Button
            variant="primary"
            icon="checkCircle"
            onClick={() => {
              toasts.notImplemented('Утвердить вариант')
              onClose()
            }}
          >
            Утвердить {target.stats.letter}
          </Button>
        </>
      }
    >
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
    </Modal>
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
          {formatKm(layer.stats.lengthM)} км · {formatDuration(layer.stats.hours)}
        </span>
      </span>
      <StatusPill status={layer.stats.variant.status} />
      <Icon name="arrowRight" size={14} className="muted" />
      <StatusPill status={to} />
    </div>
  )
}
