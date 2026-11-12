import { useEffect, useState } from 'react'
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, type AuthError } from '@shared/auth'

// Общее для экрана входа (A1, A2) и смены пароля в настройках (S3).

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
      return 'Пароль ещё не создан'
    case 'busy':
      return 'Подождите: предыдущая проверка пароля ещё идёт'
  }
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
