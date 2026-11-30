import { app, BrowserWindow, ipcMain, Menu, shell } from 'electron'
import { join } from 'node:path'
import { IpcChannel, type AppInfo } from '@shared/ipc'
import { osmWayChanges } from './repository/osm'
import { registerOsmIpc, stopOsmDownload } from './osm/osmIpc'
import { registerAuthIpc } from './auth/authIpc'
import { registerBackupIpc } from './backup/backupIpc'
import { closeDatabase, getSqliteVersion, openDatabase } from './database'
import { registerGpxIpc } from './gpx/gpxIpc'
import { registerOfflineIpc, stopAreaPrefetch } from './offline/offlineIpc'
import { registerRoutesIpc } from './routesIpc'
import { registerArchiveSearchIpc } from './archiveSearchIpc'
import { registerSettingsIpc } from './settingsIpc'
import { registerTilesIpc } from './tiles/tilesIpc'
import appIcon from '../../build/icons/256x256.png?asset'

// На Windows 7 SP1 системное хранилище корневых сертификатов устарело, а
// Chromium 108 по умолчанию проверяет TLS-цепочки именно им (feature
// `ChromeRootStoreUsed` из net/base/features.cc выключен по умолчанию) —
// из-за этого запросы тайлов падают с ошибкой проверки сертификата.
// Включаем встроенный верификатор Chromium: якоря доверия (Chrome Root
// Store) зашиты в бинарник Electron, поэтому проверка не зависит от
// состояния хранилища Windows. Вызывать строго до app ready; на других
// платформах имя feature просто игнорируется, поэтому guard только win32.
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('enable-features', 'ChromeRootStoreUsed')
}

let mainWindow: BrowserWindow | null = null

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: 'MayTrail Studio',
    // На Windows окно берёт иконку из exe. На Linux её задаём явно: из tar.gz и
    // в режиме разработки приложение запускается без .desktop-ярлыка.
    ...(process.platform === 'linux' ? { icon: appIcon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  win.once('ready-to-show', () => win.show())
  win.on('closed', () => {
    mainWindow = null
  })

  // electron-vite выставляет адрес dev-сервера только в режиме `npm run dev`.
  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devServerUrl) {
    void win.loadURL(devServerUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}

function registerIpcHandlers(): void {
  // Версия и окружение нужны экрану входа, поэтому доступны без пароля (ФТ-12).
  ipcMain.handle(
    IpcChannel.GetAppInfo,
    (): AppInfo => ({
      name: app.getName(),
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      sqlite: getSqliteVersion(),
      platform: process.platform,
      arch: process.arch
    })
  )
}

function openInSystemBrowser(url: string): void {
  if (url.startsWith('https://')) void shell.openExternal(url)
}

// Electron 22 не получает обновлений безопасности (ТЗ, Р-9), поэтому окно
// приложения никогда не открывает сторонние страницы: ссылки уходят в системный браузер.
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    openInSystemBrowser(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (url === contents.getURL()) return
    event.preventDefault()
    openInSystemBrowser(url)
  })
})

// Один пользователь и один файл базы: второй экземпляр только поднимает окно первого.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  void app.whenReady().then(() => {
    if (app.isPackaged) Menu.setApplicationMenu(null)

    openDatabase()
    registerIpcHandlers()
    registerAuthIpc()
    registerGpxIpc()
    osmWayChanges.addEventListener('change', () => mainWindow?.webContents.send(IpcChannel.OsmLinesChanged))
    registerOsmIpc()
    registerRoutesIpc()
    registerArchiveSearchIpc()
    registerSettingsIpc()
    registerTilesIpc()
    registerOfflineIpc()
    registerBackupIpc()
    mainWindow = createMainWindow()
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('will-quit', () => {
    stopOsmDownload()
    stopAreaPrefetch()
    closeDatabase()
  })
}
