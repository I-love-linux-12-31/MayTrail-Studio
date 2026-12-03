import { net } from 'electron'

export class OfflineDownloadError extends Error {
  constructor() {
    super('Нет интернета. После подключения можно продолжить загрузку.')
  }
}

export function requireDownloadConnection(): void {
  if (!net.isOnline()) throw new OfflineDownloadError()
}
