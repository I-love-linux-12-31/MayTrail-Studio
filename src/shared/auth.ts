// Вход по паролю (ФТ-12): общие для основного процесса и интерфейса правила и
// типы. Модуль не импортирует ни electron, ни node: его собирают все три части.

/** Минимальная длина пароля (макет A1: «Не короче 6 символов»). */
export const PASSWORD_MIN_LENGTH = 6

/**
 * Верхняя граница длины: пароль хэшируется scrypt в основном процессе, и
 * произвольно длинная строка из IPC не должна его занимать.
 */
export const PASSWORD_MAX_LENGTH = 256

/** Состояние входа: задан ли пароль и открыт ли доступ к данным. */
export interface AuthStatus {
  /** false — первый запуск: пароль ещё не создан (макет A1). */
  hasPassword: boolean
  /** true — пароль введён верно, данные маршрутов доступны. */
  unlocked: boolean
}

/**
 * Причина отказа:
 *  - wrong_password — пароль (или текущий пароль при смене) неверен;
 *  - too_short / too_long — новый пароль не проходит по длине;
 *  - password_exists — пароль уже создан, повторное создание запрещено;
 *  - no_password — пароль ещё не создан, входить не с чем;
 *  - busy — предыдущая проверка ещё не закончилась (перебор параллельными
 *    запросами в обход задержки).
 */
export type AuthError = 'wrong_password' | 'too_short' | 'too_long' | 'password_exists' | 'no_password' | 'busy'

export type AuthResult = { ok: true } | { ok: false; error: AuthError }

/** Длина в символах Юникода, а не в UTF-16: эмодзи и т.п. считаются за один. */
export function passwordLength(password: string): number {
  return Array.from(password).length
}

/** Проверка нового пароля по длине; null — пароль подходит. */
export function validateNewPassword(password: string): 'too_short' | 'too_long' | null {
  const length = passwordLength(password)
  if (length < PASSWORD_MIN_LENGTH) return 'too_short'
  if (length > PASSWORD_MAX_LENGTH) return 'too_long'
  return null
}
