import { useEffect, useState } from 'react'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, validateNewPassword, type AuthError } from '@shared/auth'

// Общее для экрана входа (A1, A2) и раздела «Пароль» в настройках (S3).

export const PASSWORD_HINT = `Не короче ${PASSWORD_MIN_LENGTH} символов`

/** Текст ошибки входа для пользователя. */
export function authErrorText(error: AuthError): string {
  switch (error) {
    case 'wrong_password':
      return 'Неверный пароль. Проверьте раскладку клавиатуры.'
    case 'too_short':
      return PASSWORD_HINT
    case 'too_long':
      return `Не длиннее ${PASSWORD_MAX_LENGTH} символов`
    case 'password_exists':
      return 'Пароль уже создан — войдите с ним'
    case 'no_password':
      return 'Пароль не задан'
    case 'busy':
      return 'Подождите: предыдущая проверка пароля ещё идёт'
  }
}

/** Что показать под полями «новый пароль» и «повтор». */
export interface NewPasswordCheck {
  /** Пароль не проходит по длине — сохранять нельзя. */
  lengthError: 'too_short' | 'too_long' | null
  /** Повтор не совпадает — сохранять нельзя. */
  mismatch: boolean
  /** Подсветить подсказку длины как ошибку. */
  showLengthError: boolean
  /** Показать «Пароли не совпадают». */
  showMismatch: boolean
}

/**
 * Проверка нового пароля и повтора. Ошибку длины показываем после попытки
 * сохранить, несовпадение — после попытки или когда повтор набран не короче
 * пароля: не мешаем, пока пользователь ещё печатает.
 */
export function checkNewPassword(password: string, repeat: string, submitted: boolean): NewPasswordCheck {
  const lengthError = validateNewPassword(password)
  const mismatch = repeat !== password
  return {
    lengthError,
    mismatch,
    showLengthError: submitted && lengthError !== null,
    showMismatch: mismatch && (submitted || (repeat.length > 0 && repeat.length >= password.length))
  }
}

/** Подсказка под полем нового пароля: длина или «слишком длинный». */
export function newPasswordHint(check: NewPasswordCheck): string {
  return check.lengthError === 'too_long' ? authErrorText('too_long') : PASSWORD_HINT
}

/**
 * Включён ли Caps Lock. Состояние известно только после первого события
 * клавиатуры или мыши; на Linux keydown самой клавиши Caps Lock сообщает
 * прежнее состояние, поэтому слушаем и keyup.
 */
export function useCapsLock(): boolean {
  const [enabled, setEnabled] = useState(false)

  useEffect(() => {
    function update(event: KeyboardEvent | MouseEvent): void {
      if (typeof event.getModifierState === 'function') setEnabled(event.getModifierState('CapsLock'))
    }
    window.addEventListener('keydown', update)
    window.addEventListener('keyup', update)
    window.addEventListener('mousedown', update)
    return () => {
      window.removeEventListener('keydown', update)
      window.removeEventListener('keyup', update)
      window.removeEventListener('mousedown', update)
    }
  }, [])

  return enabled
}
