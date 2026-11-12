import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Icon, type IconName } from './Icon'

// Всплывающие сообщения внизу окна (макеты E8, E9): результат действия,
// ошибка слоя, предупреждение — с необязательной кнопкой («Отменить»,
// «Повторить», «Показать»).

export type ToastKind = 'info' | 'success' | 'warning' | 'error'

export interface ToastOptions {
  kind?: ToastKind
  text: string
  action?: { label: string; onClick: () => void }
}

interface ToastItem extends ToastOptions {
  id: number
}

interface ToastApi {
  show: (options: ToastOptions) => void
  /** Заглушка ещё не реализованной функции каркаса. */
  notImplemented: (feature: string) => void
}

const ToastContext = createContext<ToastApi | null>(null)

const ICON: Record<ToastKind, IconName> = {
  info: 'info',
  success: 'checkCircle',
  warning: 'alertTriangle',
  error: 'xCircle'
}

const LIFETIME_MS = 5000
const MAX_TOASTS = 3

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const nextId = useRef(1)

  const dismiss = useCallback((id: number) => {
    setToasts(list => list.filter(toast => toast.id !== id))
  }, [])

  const show = useCallback((options: ToastOptions) => {
    const id = nextId.current++
    setToasts(list => [...list.filter(toast => toast.text !== options.text), { ...options, id }].slice(-MAX_TOASTS))
  }, [])

  const api = useMemo<ToastApi>(
    () => ({
      show,
      notImplemented: feature => show({ kind: 'info', text: `«${feature}» — появится в следующих версиях` })
    }),
    [show]
  )

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map(toast => (
          <Toast key={toast.id} toast={toast} onDismiss={() => dismiss(toast.id)} />
        ))}
      </div>
    </ToastContext.Provider>
  )
}

function Toast({ toast, onDismiss }: { toast: ToastItem; onDismiss: () => void }) {
  const kind = toast.kind ?? 'info'
  const onDismissRef = useRef(onDismiss)
  onDismissRef.current = onDismiss

  useEffect(() => {
    const timer = window.setTimeout(() => onDismissRef.current(), kind === 'error' ? LIFETIME_MS * 2 : LIFETIME_MS)
    return () => window.clearTimeout(timer)
  }, [kind])

  return (
    <div className={`toast toast--${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <Icon name={ICON[kind]} size={16} className="toast__icon" />
      <span className="toast__text">{toast.text}</span>
      {toast.action !== undefined && (
        <button
          type="button"
          className="toast__action"
          onClick={() => {
            toast.action?.onClick()
            onDismiss()
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button type="button" className="toast__close" aria-label="Закрыть" onClick={onDismiss}>
        <Icon name="x" size={14} />
      </button>
    </div>
  )
}

export function useToasts(): ToastApi {
  const api = useContext(ToastContext)
  if (api === null) throw new Error('useToasts вне ToastProvider')
  return api
}
