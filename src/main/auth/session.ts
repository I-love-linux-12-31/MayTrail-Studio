// Сессия входа (ФТ-12): один пользователь, один процесс приложения. Пока
// пароль не введён, основной процесс не отдаёт интерфейсу данные маршрутов и
// настроек (см. guard.ts) — критерий приёмки «без верного пароля данные
// маршрутов недоступны» выполняется здесь, а не в интерфейсе.

import { validateNewPassword, type AuthResult, type AuthStatus } from '@shared/auth'
import { getSettings, updateSettings } from '../repository/settings'
import { hashPassword, verifyPassword, type StoredPassword } from './password'

/** Задержка после неверного пароля растёт с числом ошибок подряд — до этого предела. */
const MAX_FAILURE_DELAY_MS = 5000
const FAILURE_DELAY_STEP_MS = 500

let unlocked = false
let consecutiveFailures = 0
let busy = false

export function isUnlocked(): boolean {
  return unlocked
}

/** Бросает ошибку, если вход не выполнен: так защищённые IPC отказывают в данных. */
export function assertUnlocked(): void {
  if (!unlocked) throw new Error('Приложение заблокировано: войдите по паролю')
}

export function getAuthStatus(): AuthStatus {
  return { hasPassword: readStoredPassword() !== null, unlocked }
}

/** Первый запуск (макет A1): создаёт пароль и сразу открывает доступ. */
export function createPassword(password: string): Promise<AuthResult> {
  return exclusive(async () => {
    if (readStoredPassword() !== null) return { ok: false, error: 'password_exists' }
    const invalid = validateNewPassword(password)
    if (invalid !== null) return { ok: false, error: invalid }
    await savePassword(password)
    consecutiveFailures = 0
    unlocked = true
    return { ok: true }
  })
}

/** Вход (макет A2). */
export function login(password: string): Promise<AuthResult> {
  return exclusive(async () => {
    const stored = readStoredPassword()
    if (stored === null) return { ok: false, error: 'no_password' }
    if (!(await checkPassword(password, stored))) return { ok: false, error: 'wrong_password' }
    unlocked = true
    return { ok: true }
  })
}

/** Блокировка по кнопке «замок»: до следующего входа данные снова недоступны. */
export function lock(): void {
  unlocked = false
}

/** Смена пароля в настройках (макет S3): нужен вход и верный текущий пароль. */
export function changePassword(currentPassword: string, newPassword: string): Promise<AuthResult> {
  assertUnlocked()
  return exclusive(async () => {
    const stored = readStoredPassword()
    if (stored === null) return { ok: false, error: 'no_password' }
    if (!(await checkPassword(currentPassword, stored))) return { ok: false, error: 'wrong_password' }
    const invalid = validateNewPassword(newPassword)
    if (invalid !== null) return { ok: false, error: invalid }
    await savePassword(newPassword)
    return { ok: true }
  })
}

/** Сбрасывает состояние сессии — только для тестов. */
export function resetSessionForTests(): void {
  unlocked = false
  consecutiveFailures = 0
  busy = false
}

function readStoredPassword(): StoredPassword | null {
  const { passwordHash, passwordSalt } = getSettings()
  return passwordHash !== null && passwordSalt !== null ? { hash: passwordHash, salt: passwordSalt } : null
}

async function savePassword(password: string): Promise<void> {
  const { hash, salt } = await hashPassword(password)
  updateSettings({ passwordHash: hash, passwordSalt: salt })
}

/**
 * Проверка с задержкой после ошибки: перебор паролей через интерфейс
 * замедляется, а верный пароль сбрасывает счётчик.
 */
async function checkPassword(password: string, stored: StoredPassword): Promise<boolean> {
  if (await verifyPassword(password, stored)) {
    consecutiveFailures = 0
    return true
  }
  consecutiveFailures += 1
  await delay(Math.min(FAILURE_DELAY_STEP_MS * consecutiveFailures, MAX_FAILURE_DELAY_MS))
  return false
}

/** Одна проверка за раз: параллельные запросы не обходят задержку после ошибки. */
async function exclusive(task: () => Promise<AuthResult>): Promise<AuthResult> {
  if (busy) return { ok: false, error: 'busy' }
  busy = true
  try {
    return await task()
  } finally {
    busy = false
  }
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}
