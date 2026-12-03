import { IpcChannel } from '@shared/ipc'
import type { WholeArchiveSearch } from '@shared/archiveAlignment'
import { searchWholeArchive } from './archiveMatch'
import { handleProtected } from './auth/guard'
import { assertUnlocked } from './auth/session'

/** IPC поиска по всему архиву: у окна идёт не больше одного поиска, новый отменяет прежний. */
export function registerArchiveSearchIpc(): void {
  const searches = new Map<number, { token: unknown; controller: AbortController }>()
  handleProtected(IpcChannel.ArchiveSearchCancel, ({ sender }, token) => {
    const search = searches.get(sender.id)
    if (search && search.token === token) search.controller.abort()
  })
  handleProtected(IpcChannel.ArchiveSearchAll, async ({ sender }, request, token) => {
    if (!request || typeof request !== 'object' || typeof token !== 'string') throw new Error('Некорректный запрос поиска')
    const senderId = sender.id
    searches.get(senderId)?.controller.abort()
    const controller = new AbortController()
    const stop = () => controller.abort()
    searches.set(senderId, { controller, token })
    sender.once('destroyed', stop)
    try {
      const pairs = await searchWholeArchive(request as WholeArchiveSearch, controller.signal, status => {
        // Блокировка во время поиска прерывает его: данные архива наружу больше не идут.
        assertUnlocked()
        sender.send(IpcChannel.ArchiveSearchProgress, token, status)
      })
      assertUnlocked()
      return pairs
    } finally {
      sender.removeListener('destroyed', stop)
      if (searches.get(senderId)?.controller === controller) searches.delete(senderId)
    }
  })
}
