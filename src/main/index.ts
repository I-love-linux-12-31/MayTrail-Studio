import { app, BrowserWindow, ipcMain, Menu, shell } from 'electron'
import { join } from 'node:path'
import { IpcChannel, type AppInfo } from '@shared/ipc'
import { registerAuthIpc } from './auth/authIpc'
import { closeDatabase, getSqliteVersion, openDatabase } from './database'
import { registerGpxIpc } from './gpx/gpxIpc'
import { registerRoutesIpc } from './routesIpc'
import { registerSettingsIpc } from './settingsIpc'
import { registerTilesIpc } from './tiles/tilesIpc'

let mainWindow: BrowserWindow | null = null

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: 'MayTrail Studio',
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
    registerRoutesIpc()
    registerSettingsIpc()
    registerTilesIpc()
    mainWindow = createMainWindow()
  })

  app.on('window-all-closed', () => {
    app.quit()
  })

  app.on('will-quit', () => {
    closeDatabase()
  })
}
