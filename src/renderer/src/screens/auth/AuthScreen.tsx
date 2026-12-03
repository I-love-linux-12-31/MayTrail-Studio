import { useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Icon } from '../../components/Icon'
import { Button, Callout, Logo } from '../../components/ui'
import { authErrorText, checkNewPassword, newPasswordHint, useCapsLock } from '../../lib/auth'
import { describeError } from '../../lib/format'

// Экран входа (ФТ-12, макеты A1 и A2). Пароль проверяет основной процесс:
// до верного пароля он не отдаёт ни маршруты, ни настройки, ни тайлы. Без
// пароля (выбрано при первом запуске или в настройках) экран не показывается.

interface AuthScreenProps {
  /** false — первый запуск: задать пароль или отказаться от него (A1); true — вход (A2). */
  hasPassword: boolean
  version: string | null
  /** Доступ открыт — показать приложение; hasPassword — задан ли теперь пароль. */
  onUnlocked: (hasPassword: boolean) => void
  /** Состояние пароля в основном процессе не совпало с экраном — перечитать. */
  onStale: () => void
}

export function AuthScreen({ hasPassword, version, onUnlocked, onStale }: AuthScreenProps) {
  return (
    <div className="auth-screen">
      <div className="auth-card">
        <Logo />
        {hasPassword ? (
          <LoginForm onUnlocked={onUnlocked} onStale={onStale} />
        ) : (
          <SetupForm onUnlocked={onUnlocked} onStale={onStale} />
        )}
        <div className="auth-card__footer">MayTrail {version ?? ''}</div>
      </div>
    </div>
  )
}

interface FormProps {
  onUnlocked: (hasPassword: boolean) => void
  onStale: () => void
}

/** A2 · Вход: пароль, показ символов, Caps Lock, ошибка неверного пароля. */
function LoginForm({ onUnlocked, onStale }: FormProps) {
  const [password, setPassword] = useState('')
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const capsLock = useCapsLock()

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (busy) return
    if (password === '') {
      setError('Введите пароль')
      inputRef.current?.focus()
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await window.maytrail.login(password)
      if (result.ok) {
        onUnlocked(true)
        return
      }
      if (result.error === 'no_password') {
        onStale()
        return
      }
      setError(authErrorText(result.error))
    } catch (reason) {
      setError(describeError(reason))
    }
    setBusy(false)
    // Неверный пароль выделяется целиком: новый набор сразу его заменит.
    window.requestAnimationFrame(() => inputRef.current?.select())
  }

  return (
    <form className="auth-form" onSubmit={event => void submit(event)} noValidate>
      <div>
        <h1 className="auth-form__title">Вход</h1>
        <p className="auth-form__subtitle">Майская прогулка · данные на этом компьютере</p>
      </div>
      <div className="field">
        <label className="field__label" htmlFor="login-password">
          Пароль
        </label>
        <div className="password-row">
          <input
            ref={inputRef}
            id="login-password"
            className={`input${error !== null ? ' input--error' : ''}`}
            type={visible ? 'text' : 'password'}
            value={password}
            autoFocus
            autoComplete="current-password"
            spellCheck={false}
            readOnly={busy}
            aria-invalid={error !== null}
            aria-describedby={error !== null ? 'login-error' : undefined}
            onChange={event => {
              setPassword(event.target.value)
              setError(null)
            }}
          />
          <button
            type="button"
            className="password-row__toggle"
            aria-label={visible ? 'Скрыть пароль' : 'Показать пароль'}
            title={visible ? 'Скрыть пароль' : 'Показать пароль'}
            aria-pressed={visible}
            onClick={() => {
              setVisible(value => !value)
              inputRef.current?.focus()
            }}
          >
            <Icon name={visible ? 'eyeOff' : 'eye'} size={16} />
          </button>
        </div>
        {error !== null && (
          <div id="login-error" className="field__error" role="alert">
            {error}
          </div>
        )}
      </div>
      <CapsLockNotice enabled={capsLock} />
      <Button type="submit" variant="primary" icon={busy ? undefined : 'arrowRight'} block disabled={busy}>
        {busy ? 'Проверка…' : 'Войти'}
      </Button>
    </form>
  )
}

/**
 * A1 · Первый запуск: пароль необязателен. Задать его (с повтором и
 * предупреждением) или продолжить без пароля; позже это меняется в настройках.
 */
function SetupForm({ onUnlocked, onStale }: FormProps) {
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const [busy, setBusy] = useState<'save' | 'skip' | null>(null)
  const passwordRef = useRef<HTMLInputElement>(null)
  const repeatRef = useRef<HTMLInputElement>(null)
  const capsLock = useCapsLock()

  const check = checkNewPassword(password, repeat, submitted)

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (busy !== null) return
    setSubmitted(true)
    setServerError(null)
    if (check.lengthError !== null) {
      passwordRef.current?.focus()
      return
    }
    if (check.mismatch) {
      repeatRef.current?.focus()
      return
    }
    setBusy('save')
    try {
      const result = await window.maytrail.createPassword(password)
      if (result.ok) {
        onUnlocked(true)
        return
      }
      if (result.error === 'password_exists') {
        onStale()
        return
      }
      setServerError(authErrorText(result.error))
    } catch (reason) {
      setServerError(describeError(reason))
    }
    setBusy(null)
  }

  async function skip(): Promise<void> {
    if (busy !== null) return
    setServerError(null)
    setBusy('skip')
    try {
      const result = await window.maytrail.skipPassword()
      if (result.ok) {
        onUnlocked(false)
        return
      }
      if (result.error === 'password_exists') {
        onStale()
        return
      }
      setServerError(authErrorText(result.error))
    } catch (reason) {
      setServerError(describeError(reason))
    }
    setBusy(null)
  }

  // Enter в первом поле при пустом повторе — перейти к повтору, а не ругаться.
  function onPasswordKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'Enter' && repeat === '' && check.lengthError === null) {
      event.preventDefault()
      repeatRef.current?.focus()
    }
  }

  return (
    <form className="auth-form" onSubmit={event => void submit(event)} noValidate>
      <div>
        <h1 className="auth-form__title">Пароль для входа</h1>
        <p className="auth-form__subtitle">
          Необязательно: с паролем маршруты открываются только после входа. Задать или отключить пароль можно
          позже в настройках.
        </p>
      </div>
      <div className="field">
        <label className="field__label" htmlFor="new-password">
          Пароль
        </label>
        <input
          ref={passwordRef}
          id="new-password"
          className={`input${check.showLengthError ? ' input--error' : ''}`}
          type="password"
          value={password}
          autoFocus
          autoComplete="new-password"
          spellCheck={false}
          readOnly={busy !== null}
          aria-invalid={check.showLengthError}
          aria-describedby="new-password-hint"
          onKeyDown={onPasswordKeyDown}
          onChange={event => setPassword(event.target.value)}
        />
        <div id="new-password-hint" className={check.showLengthError ? 'field__error' : 'field__hint'}>
          {newPasswordHint(check)}
        </div>
      </div>
      <div className="field">
        <label className="field__label" htmlFor="repeat-password">
          Повторите пароль
        </label>
        <input
          ref={repeatRef}
          id="repeat-password"
          className={`input${check.showMismatch ? ' input--error' : ''}`}
          type="password"
          value={repeat}
          autoComplete="new-password"
          spellCheck={false}
          readOnly={busy !== null}
          aria-invalid={check.showMismatch}
          aria-describedby={check.showMismatch ? 'repeat-password-error' : undefined}
          onChange={event => setRepeat(event.target.value)}
        />
        {check.showMismatch && (
          <div id="repeat-password-error" className="field__error">
            Пароли не совпадают
          </div>
        )}
      </div>
      <CapsLockNotice enabled={capsLock} />
      <Callout kind="warning">
        Восстановить забытый пароль нельзя. Сразу после настройки сохраните резервную копию (Настройки →
        Резервная копия).
      </Callout>
      {serverError !== null && (
        <div className="field__error" role="alert">
          {serverError}
        </div>
      )}
      <div className="auth-form__actions">
        <Button type="submit" variant="primary" block disabled={busy !== null}>
          {busy === 'save' ? 'Сохранение…' : 'Сохранить и продолжить'}
        </Button>
        <Button type="button" block disabled={busy !== null} onClick={() => void skip()}>
          {busy === 'skip' ? 'Открываем…' : 'Продолжить без пароля'}
        </Button>
      </div>
    </form>
  )
}

function CapsLockNotice({ enabled }: { enabled: boolean }) {
  if (!enabled) return null
  return (
    <div className="caps-lock" role="status">
      <span className="kbd">Caps Lock</span>
      <span className="caps-lock__state">включён</span>
    </div>
  )
}
