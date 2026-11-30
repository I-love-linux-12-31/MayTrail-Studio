// Сессия входа (ФТ-12): один пользователь, один процесс приложения. Пароль
// необязателен: при первом запуске его можно задать или отказаться, позже —
// задать, сменить или отключить в настройках. Пока заданный пароль не введён,
// основной процесс не отдаёт интерфейсу данные маршрутов и настроек (см.
// guard.ts) — критерий приёмки «без верного пароля данные маршрутов
// недоступны» выполняется здесь, а не в интерфейсе.

import { validateNewPassword, type AuthResult, type AuthStatus } from '@shared/auth'
import { getSettings, updateSettings } from '../repository/settings'
import { hashPassword, verifyPassword, type StoredPassword } from './password'

/** Задержка после неверного пароля растёт с числом ошибок подряд — до этого предела. */
const MAX_FAILURE_DELAY_MS = 5000
const FAILURE_DELAY_STEP_MS = 500

/**
 * Режим входа по данным базы:
 *  - setup — первый запуск: пароля нет и выбор не сделан, данные закрыты;
 *  - none — пользователь выбрал работу без пароля, данные открыты всегда;
 *  - password — пароль задан, данные открыты после входа.
 * Заданный пароль важнее флага «без пароля».
 */
type PasswordState = { kind: 'setup' } | { kind: 'none' } | { kind: 'password'; stored: StoredPassword }

let unlocked = false
let consecutiveFailures = 0
let busy = false

export function isUnlocked(): boolean {
  if (unlocked) return true
  // Без пароля доступ открыт с первого запроса после запуска.
  if (readPasswordState().kind === 'none') unlocked = true
  return unlocked
}

/** Бросает ошибку, если вход не выполнен: так защищённые IPC отказывают в данных. */
export function assertUnlocked(): void {
  if (!isUnlocked()) throw new Error('Приложение заблокировано: войдите по паролю')
}

export function getAuthStatus(): AuthStatus {
  const state = readPasswordState()
  return {
    hasPassword: state.kind === 'password',
    setupRequired: state.kind === 'setup',
    unlocked: isUnlocked()
  }
}

/**
 * Задаёт пароль и открывает доступ: при первом запуске (макет A1) или в
 * настройках, если приложение работало без пароля. Заменить уже заданный
 * пароль так нельзя — для этого есть changePassword с текущим паролем.
 */
export function createPassword(password: string): Promise<AuthResult> {
  return exclusive(async () => {
    if (readPasswordState().kind === 'password') return { ok: false, error: 'password_exists' }
    const invalid = validateNewPassword(password)
    if (invalid !== null) return { ok: false, error: invalid }
    await savePassword(password)
    consecutiveFailures = 0
    unlocked = true
    return { ok: true }
  })
}

/** Первый запуск (макет A1): «Продолжить без пароля» — приложение открывается сразу. */
export function skipPassword(): Promise<AuthResult> {
  return exclusive(async () => {
    const state = readPasswordState()
    if (state.kind === 'password') return { ok: false, error: 'password_exists' }
    if (state.kind === 'setup') updateSettings({ passwordDisabled: true })
    unlocked = true
    return { ok: true }
  })
}

/** Вход (макет A2). */
export function login(password: string): Promise<AuthResult> {
  return exclusive(async () => {
    const state = readPasswordState()
    if (state.kind !== 'password') return { ok: false, error: 'no_password' }
    if (!(await checkPassword(password, state.stored))) return { ok: false, error: 'wrong_password' }
    unlocked = true
    return { ok: true }
  })
}

/**
 * Блокировка по кнопке «замок»: до следующего входа данные снова недоступны.
 * Без пароля блокировать нечем — доступ остаётся открытым.
 */
export function lock(): void {
  unlocked = false
}

/** Смена пароля в настройках (макет S3): нужен вход и верный текущий пароль. */
export function changePassword(currentPassword: string, newPassword: string): Promise<AuthResult> {
  assertUnlocked()
  return exclusive(async () => {
    const state = readPasswordState()
    if (state.kind !== 'password') return { ok: false, error: 'no_password' }
    if (!(await checkPassword(currentPassword, state.stored))) return { ok: false, error: 'wrong_password' }
    const invalid = validateNewPassword(newPassword)
    if (invalid !== null) return { ok: false, error: invalid }
    await savePassword(newPassword)
    return { ok: true }
  })
}

/**
 * Отключение пароля в настройках: нужен вход и верный текущий пароль. Хэш и
 * соль удаляются, дальше приложение открывается без входа.
 */
export function disablePassword(currentPassword: string): Promise<AuthResult> {
  assertUnlocked()
  return exclusive(async () => {
    const state = readPasswordState()
    if (state.kind !== 'password') return { ok: false, error: 'no_password' }
    if (!(await checkPassword(currentPassword, state.stored))) return { ok: false, error: 'wrong_password' }
    updateSettings({ passwordHash: null, passwordSalt: null, passwordDisabled: true })
    unlocked = true
    return { ok: true }
  })
}

/** Сбрасывает состояние сессии — только для тестов (и как новый запуск приложения). */
export function resetSessionForTests(): void {
  unlocked = false
  consecutiveFailures = 0
  busy = false
}

function readPasswordState(): PasswordState {
  const { passwordHash, passwordSalt, passwordDisabled } = getSettings()
  if (passwordHash !== null && passwordSalt !== null) {
    return { kind: 'password', stored: { hash: passwordHash, salt: passwordSalt } }
  }
  return passwordDisabled ? { kind: 'none' } : { kind: 'setup' }
}

async function savePassword(password: string): Promise<void> {
  const { hash, salt } = await hashPassword(password)
  updateSettings({ passwordHash: hash, passwordSalt: salt, passwordDisabled: false })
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
