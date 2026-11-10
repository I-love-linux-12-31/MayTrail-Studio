import { contextBridge, ipcRenderer } from 'electron'
import { IpcChannel, type MayTrailApi } from '@shared/ipc'

// Preload работает в песочнице (sandbox: true): доступны только electron и
// ограниченный набор модулей Node. Вся работа с диском и SQLite — в основном процессе.
const api: MayTrailApi = {
  getAppInfo: () => ipcRenderer.invoke(IpcChannel.GetAppInfo),
  pickGpxFiles: () => ipcRenderer.invoke(IpcChannel.GpxPickFiles),
  importGpxFiles: (paths, year) => ipcRenderer.invoke(IpcChannel.GpxImportFiles, { paths, year }),
  listRoutes: () => ipcRenderer.invoke(IpcChannel.RoutesList),
  getRouteTrack: routeId => ipcRenderer.invoke(IpcChannel.RoutesTrack, { routeId }),
  exportRoute: routeId => ipcRenderer.invoke(IpcChannel.RoutesExport, { routeId })
}

contextBridge.exposeInMainWorld('maytrail', api)
