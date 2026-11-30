// IPC входа (ФТ-12). Статус, создание пароля, отказ от него при первом запуске,
// вход и блокировка доступны без входа — иначе войти было бы нечем; смена и
// отключение пароля — только после входа.

import { ipcMain } from 'electron'
import type { AuthResult, AuthStatus } from '@shared/auth'
import { IpcChannel } from '@shared/ipc'
import { handleProtected } from './guard'
import { changePassword, createPassword, disablePassword, getAuthStatus, lock, login, skipPassword } from './session'

export function registerAuthIpc(): void {
  ipcMain.handle(IpcChannel.AuthStatus, (): AuthStatus => getAuthStatus())

  ipcMain.handle(IpcChannel.AuthCreatePassword, (_event, request: unknown): Promise<AuthResult> => {
    return createPassword(readString(request, 'password'))
  })

  ipcMain.handle(IpcChannel.AuthSkipPassword, (): Promise<AuthResult> => skipPassword())

  ipcMain.handle(IpcChannel.AuthLogin, (_event, request: unknown): Promise<AuthResult> => {
    return login(readString(request, 'password'))
  })

  ipcMain.handle(IpcChannel.AuthLock, (): void => lock())

  handleProtected(IpcChannel.AuthChangePassword, (_event, request: unknown): Promise<AuthResult> => {
    return changePassword(readString(request, 'currentPassword'), readString(request, 'newPassword'))
  })

  handleProtected(IpcChannel.AuthDisablePassword, (_event, request: unknown): Promise<AuthResult> => {
    return disablePassword(readString(request, 'currentPassword'))
  })
}

function readString(request: unknown, field: string): string {
  if (typeof request !== 'object' || request === null) {
    throw new Error('Некорректный запрос входа')
  }
  const value = (request as Record<string, unknown>)[field]
  if (typeof value !== 'string') throw new Error(`Некорректное поле запроса: ${field}`)
  return value
}
