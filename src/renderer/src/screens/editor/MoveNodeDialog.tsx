import type { EditorDetails } from '@shared/ipc'
import { nodeConnections } from '@shared/variantPath'
import type { Position } from '@shared/model'
import { ActionDialog } from '../../components/ActionDialog'
import { variantLetter } from '../../lib/format'

export interface NodeMove {
  nodeId: number
  from: Position
  to: Position
  approvedVariantId: number
  distanceM: number
}

export function MoveNodeDialog({ move, details, onSaved, onClose }: {
  move: NodeMove; details: EditorDetails; onSaved: (saved: EditorDetails) => void; onClose: () => void
}) {
  const { segmentIds } = nodeConnections(details, move.nodeId)
  return <ActionDialog title="Переместить узел?" submitLabel="Переместить" onClose={onClose}
    onSubmit={async () => onSaved(await window.maytrail.moveRouteNode(details.route.id, move.nodeId, move.from, move.to, move.approvedVariantId))}>
    <p>Сдвиг на {Math.round(move.distanceM)} м изменит концы прилегающих участков.</p>
    <ul>{details.variants.map((v, i) => {
      const positions = v.segmentIds.flatMap((id, index) => segmentIds.has(id) ? [String(index + 1).padStart(2, '0')] : [])
      return positions.length > 0 && <li key={v.id}>Вариант {variantLetter(i)}{v.name && ` · ${v.name}`} — участки {positions.join(', ')}{v.id === move.approvedVariantId && <strong> · перейдёт из утверждённого в черновик</strong>}</li>
    })}</ul>
  </ActionDialog>
}
