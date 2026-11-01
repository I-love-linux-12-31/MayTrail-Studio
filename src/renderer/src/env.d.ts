import type { MayTrailApi } from '@shared/ipc'

declare global {
  interface Window {
    /** API основного процесса, опубликованный в src/preload/index.ts. */
    maytrail: MayTrailApi
  }
}

export {}
