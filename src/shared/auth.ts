// Вход по паролю (ФТ-12, пароль необязателен): общие для основного процесса и
// интерфейса правила и типы. Модуль не импортирует ни electron, ни node: его
// собирают все три части.

/** Минимальная длина пароля (макет A1: «Не короче 6 символов»). */
export const PASSWORD_MIN_LENGTH = 6

/**
 * Верхняя граница длины: пароль хэшируется scrypt в основном процессе, и
 * произвольно длинная строка из IPC не должна его занимать.
 */
export const PASSWORD_MAX_LENGTH = 256

/**
 * Состояние входа. Пароль необязателен, возможны три режима:
 *  - первый запуск — пароля нет и выбор не сделан (setupRequired, макет A1):
 *    задать пароль или продолжить без него;
 *  - без пароля — данные доступны сразу после запуска (unlocked всегда true);
 *  - с паролем — данные доступны после входа (макет A2).
 */
export interface AuthStatus {
  /** true — пароль задан, данные открываются только после входа. */
  hasPassword: boolean
  /** true — первый запуск: пользователь ещё не решил, нужен ли пароль (макет A1). */
  setupRequired: boolean
  /** true — данные маршрутов доступны: пароль введён верно или пароль не используется. */
  unlocked: boolean
}

/**
 * Причина отказа:
 *  - wrong_password — пароль (или текущий пароль при смене) неверен;
 *  - too_short / too_long — новый пароль не проходит по длине;
 *  - password_exists — пароль уже создан: повторно создать его или перейти
 *    к работе без пароля без текущего пароля нельзя;
 *  - no_password — пароль не задан: входить, менять или отключать нечего;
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
