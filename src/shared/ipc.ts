// Контракт между основным процессом, preload и интерфейсом.
// Модуль не должен импортировать ни electron, ни node: его собирают все три части.

export const IpcChannel = {
  GetAppInfo: 'app:get-info'
} as const

export interface AppInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  sqlite: string
  platform: string
  arch: string
}

/** API, который preload публикует в `window.maytrail`. */
export interface MayTrailApi {
  getAppInfo(): Promise<AppInfo>
}
