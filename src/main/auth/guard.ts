// Защищённые IPC-обработчики (ФТ-12): пока вход не выполнен, обработчик не
// вызывается и интерфейс получает ошибку вместо данных.

import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { assertUnlocked } from './session'

type InvokeListener = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown

/** Как ipcMain.handle, но только после входа по паролю. */
export function handleProtected(channel: string, listener: InvokeListener): void {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    assertUnlocked()
    return listener(event, ...args)
  })
}
