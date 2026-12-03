// IPC подготовки к работе без интернета: оценка, запуск, остановка и
// состояние заблаговременной загрузки области (ФТ-06, ФТ-15). Только после
// входа по паролю (ФТ-12).

import { net } from 'electron'
import { IpcChannel } from '@shared/ipc'
import { handleProtected } from '../auth/guard'
import { areaPrefetchStatus, estimateAreaPrefetch, startAreaPrefetch, stopAreaPrefetch } from './areaPrefetch'
export { stopAreaPrefetch } from './areaPrefetch'

export function registerOfflineIpc(): void {
  handleProtected(IpcChannel.OfflineEstimate, (_event, request) => estimateAreaPrefetch(request))
  handleProtected(IpcChannel.OfflineStart, (_event, request) => {
    if (!net.isOnline()) throw new Error('Для загрузки области нужен интернет')
    return startAreaPrefetch(request)
  })
  handleProtected(IpcChannel.OfflineStop, () => {
    stopAreaPrefetch()
    return areaPrefetchStatus()
  })
  handleProtected(IpcChannel.OfflineStatus, areaPrefetchStatus)
}
