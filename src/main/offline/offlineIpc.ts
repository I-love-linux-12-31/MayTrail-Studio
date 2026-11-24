// IPC подготовки к работе без интернета: оценка, запуск, остановка и
// состояние заблаговременной загрузки области (ФТ-06, ФТ-15). Только после
// входа по паролю (ФТ-12).

import { IpcChannel } from '@shared/ipc'
import { handleProtected } from '../auth/guard'
import { areaPrefetchStatus, estimateAreaPrefetch, startAreaPrefetch, stopAreaPrefetch } from './areaPrefetch'
export { stopAreaPrefetch } from './areaPrefetch'

export function registerOfflineIpc(): void {
  handleProtected(IpcChannel.OfflineEstimate, (_event, request) => estimateAreaPrefetch(request))
  handleProtected(IpcChannel.OfflineStart, (_event, request) => startAreaPrefetch(request))
  handleProtected(IpcChannel.OfflineStop, () => {
    stopAreaPrefetch()
    return areaPrefetchStatus()
  })
  handleProtected(IpcChannel.OfflineStatus, areaPrefetchStatus)
}
