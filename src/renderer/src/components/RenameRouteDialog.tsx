import type { Route } from '@shared/model'
import { ActionDialog } from './ActionDialog'

interface Props {
  route: Route
  onSaved: () => void | Promise<void>
  onClose: () => void
}

export function RenameRouteDialog({ route, onSaved, onClose }: Props) {
  return (
    <ActionDialog title="Переименовать маршрут" submitLabel="Сохранить" initialName={route.name}
      onClose={onClose} onSubmit={async name => {
        await window.maytrail.manageRoute(route.id, { kind: 'rename', name })
        await onSaved()
      }} />
  )
}
