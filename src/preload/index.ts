import { contextBridge, ipcRenderer, webFrame } from 'electron'
import { IpcChannel, type MayTrailApi } from '@shared/ipc'

// Preload работает в песочнице (sandbox: true): доступны только electron и
// ограниченный набор модулей Node. Вся работа с диском и SQLite — в основном процессе.
const api: MayTrailApi = {
  osmLines: area => ipcRenderer.invoke(IpcChannel.OsmLines, area),
  onOsmLinesChanged(callback) {
    const listener = () => callback()
    ipcRenderer.on(IpcChannel.OsmLinesChanged, listener)
    return () => { ipcRenderer.removeListener(IpcChannel.OsmLinesChanged, listener) }
  },
  osmStatus: () => ipcRenderer.invoke(IpcChannel.OsmStatus),
  downloadOsm: district => ipcRenderer.invoke(IpcChannel.OsmDownload, district),
  stopOsm: () => ipcRenderer.invoke(IpcChannel.OsmStop),
  async findSnap(id, requestId, progress) {
    const listener = (_event: Electron.IpcRendererEvent, token: string, value: import('@shared/osm').SnapProgress) => {
      if (token === requestId) progress?.(value)
    }
    if (progress) ipcRenderer.on(IpcChannel.OsmSearchProgress, listener)
    try {
      return await ipcRenderer.invoke(IpcChannel.OsmSearch, id, requestId)
    } finally {
      ipcRenderer.removeListener(IpcChannel.OsmSearchProgress, listener)
    }
  },
  cancelSnap: token => ipcRenderer.invoke(IpcChannel.OsmSearchCancel, token),
  getTrailCacheStats: () => ipcRenderer.invoke(IpcChannel.OsmCacheStats),
  clearTrailCache: scope => ipcRenderer.invoke(IpcChannel.OsmCacheClear, scope),
  estimateAreaPrefetch: request => ipcRenderer.invoke(IpcChannel.OfflineEstimate, request),
  startAreaPrefetch: request => ipcRenderer.invoke(IpcChannel.OfflineStart, request),
  stopAreaPrefetch: () => ipcRenderer.invoke(IpcChannel.OfflineStop),
  areaPrefetchStatus: () => ipcRenderer.invoke(IpcChannel.OfflineStatus),
  getAppInfo: () => ipcRenderer.invoke(IpcChannel.GetAppInfo),
  setInterfaceScale: factor => webFrame.setZoomFactor(Math.min(1.5, Math.max(1, factor))),
  getAuthStatus: () => ipcRenderer.invoke(IpcChannel.AuthStatus),
  createPassword: password => ipcRenderer.invoke(IpcChannel.AuthCreatePassword, { password }),
  skipPassword: () => ipcRenderer.invoke(IpcChannel.AuthSkipPassword),
  login: password => ipcRenderer.invoke(IpcChannel.AuthLogin, { password }),
  lock: () => ipcRenderer.invoke(IpcChannel.AuthLock),
  changePassword: (currentPassword, newPassword) =>
    ipcRenderer.invoke(IpcChannel.AuthChangePassword, { currentPassword, newPassword }),
  disablePassword: currentPassword => ipcRenderer.invoke(IpcChannel.AuthDisablePassword, { currentPassword }),
  pickGpxFiles: folder => ipcRenderer.invoke(IpcChannel.GpxPickFiles, folder),
  inspectGpxPaths: paths => ipcRenderer.invoke(IpcChannel.GpxInspect, paths),
  saveGpxReport: text => ipcRenderer.invoke(IpcChannel.GpxSaveReport, text),
  importGpxFiles: (paths, year, destination) => ipcRenderer.invoke(IpcChannel.GpxImportFiles, { paths, year, destination }),
  openRouteEditor: routeId => ipcRenderer.invoke(IpcChannel.RoutesOpenEditor, { routeId }),
  manageVariant: (routeId, variantId, action) => ipcRenderer.invoke(IpcChannel.RoutesVariant, { routeId, variantId, ...action }),
  previewDeleteNode: (routeId, nodeId, from, variantId) => ipcRenderer.invoke(IpcChannel.RoutesPreviewDeleteNode, { routeId, nodeId, from, variantId }),
  deleteRouteNode: (routeId, nodeId, from, variantId, version, confirmedVariantId) => ipcRenderer.invoke(IpcChannel.RoutesDeleteNode, { routeId, nodeId, from, variantId, version, confirmedVariantId }),
  moveRouteNode: (routeId, nodeId, from, to, confirmedVariantId) => ipcRenderer.invoke(IpcChannel.RoutesMoveNode, { routeId, nodeId, from, to, confirmedVariantId }),
  manageRoute: (routeId, action) => ipcRenderer.invoke(IpcChannel.RoutesManage, { routeId, ...action }),
  editSegment: request => ipcRenderer.invoke(IpcChannel.RoutesEditSegment, request),
  replayRouteEdit: (routeId, direction, id) => ipcRenderer.invoke(IpcChannel.RoutesHistory, { routeId, direction, id }),
  createEmptyRoute: request => ipcRenderer.invoke(IpcChannel.RoutesCreate, request),
  drawRouteLine: request => ipcRenderer.invoke(IpcChannel.RoutesDrawLine, request),
  listRoutes: () => ipcRenderer.invoke(IpcChannel.RoutesList),
  getRoutesOverview: () => ipcRenderer.invoke(IpcChannel.RoutesOverview),
  getRouteDetails: routeId => ipcRenderer.invoke(IpcChannel.RoutesDetails, { routeId }),
  getArchiveTrack: routeId => ipcRenderer.invoke(IpcChannel.ArchiveTrack, { routeId }),
  findArchiveMatch: (request, token) => ipcRenderer.invoke(IpcChannel.OsmSearch, request, token, 'archive'),
  async searchWholeArchive(request, token, progress) {
    const listener = (_event: Electron.IpcRendererEvent, sent: string, value: import('@shared/archiveAlignment').WholeArchiveProgress) => {
      if (sent === token) progress(value)
    }
    ipcRenderer.on(IpcChannel.ArchiveSearchProgress, listener)
    try {
      return await ipcRenderer.invoke(IpcChannel.ArchiveSearchAll, request, token)
    } finally {
      ipcRenderer.removeListener(IpcChannel.ArchiveSearchProgress, listener)
    }
  },
  cancelArchiveSearch: token => ipcRenderer.invoke(IpcChannel.ArchiveSearchCancel, token),
  saveArchiveEdits: (routeId, version, edits) => ipcRenderer.invoke(IpcChannel.ArchiveSave, { routeId, version, edits }),
  shiftArchiveTrack: (routeId, version, offset) => ipcRenderer.invoke(IpcChannel.ArchiveShift, { routeId, version, offset }),
  getCompareRoute: routeId => ipcRenderer.invoke(IpcChannel.CompareRoute, { routeId }),
  saveCompareRoute: (routeId, version, edits, confirmedVariantId) =>
    ipcRenderer.invoke(IpcChannel.CompareRouteSave, { routeId, version, edits, confirmedVariantId }),
  splitCompareSegment: (routeId, request) => ipcRenderer.invoke(IpcChannel.CompareSplit, { ...request, routeId }),
  getRouteTrack: routeId => ipcRenderer.invoke(IpcChannel.RoutesTrack, { routeId }),
  pickExportFolder: () => ipcRenderer.invoke(IpcChannel.RoutesExportFolder),
  exportVariants: request => ipcRenderer.invoke(IpcChannel.RoutesExportVariants, request),
  exportRoute: routeId => ipcRenderer.invoke(IpcChannel.RoutesExport, { routeId }),
  getTile: (layer, z, x, y) => ipcRenderer.invoke(IpcChannel.TilesGet, { layer, z, x, y }),
  getTileCacheStats: () => ipcRenderer.invoke(IpcChannel.TilesCacheStats),
  clearTileCache: layer => ipcRenderer.invoke(IpcChannel.TilesCacheClear, { layer }),
  getSettings: () => ipcRenderer.invoke(IpcChannel.SettingsGet),
  updateSettings: patch => ipcRenderer.invoke(IpcChannel.SettingsUpdate, patch),
  saveBackup: () => ipcRenderer.invoke(IpcChannel.BackupSave),
  pickBackup: () => ipcRenderer.invoke(IpcChannel.BackupPick),
  restoreBackup: path => ipcRenderer.invoke(IpcChannel.BackupRestore, { path }),
  revealBackup: path => ipcRenderer.invoke(IpcChannel.BackupReveal, { path })
}

contextBridge.exposeInMainWorld('maytrail', api)
