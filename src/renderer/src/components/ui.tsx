import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import type { VariantStatus } from '@shared/model'
import { Icon, type IconName } from './Icon'

// Базовые элементы интерфейса по макетам (стиль «Минимал»): кнопки, переключатель,
// логотип, плашки, статусы, модальное окно.

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  icon?: IconName
  block?: boolean
  small?: boolean
}

export function Button({ variant = 'secondary', icon, block, small, className, children, ...rest }: ButtonProps) {
  const classes = ['btn', `btn--${variant}`]
  if (block) classes.push('btn--block')
  if (small) classes.push('btn--sm')
  if (className) classes.push(className)
  return (
    <button type="button" className={classes.join(' ')} {...rest}>
      {icon !== undefined && <Icon name={icon} size={small ? 14 : 15} />}
      {children}
    </button>
  )
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName
  /** Подпись для подсказки и экранного диктора. */
  label: string
  active?: boolean
  size?: number
}

export function IconButton({ icon, label, active, size = 16, className, ...rest }: IconButtonProps) {
  const classes = ['icon-btn']
  if (active) classes.push('icon-btn--active')
  if (className) classes.push(className)
  return (
    <button type="button" className={classes.join(' ')} title={label} aria-label={label} {...rest}>
      <Icon name={icon} size={size} />
    </button>
  )
}

interface ToggleProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  disabled?: boolean
  title?: string
}

/** Переключатель «вкл/выкл» (макеты R2, E1, S1, S4). */
export function Toggle({ checked, onChange, label, disabled, title }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title ?? label}
      disabled={disabled}
      className={`toggle${checked ? ' toggle--on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle__thumb" />
    </button>
  )
}

export function Logo() {
  return (
    <div className="logo">
      <span className="logo__dot" />
      maytrail
    </div>
  )
}

type CalloutKind = 'info' | 'warning' | 'danger'

const CALLOUT_ICON: Record<CalloutKind, IconName> = {
  info: 'info',
  warning: 'alertTriangle',
  danger: 'alertTriangle'
}

/** Плашка с пояснением или предупреждением. */
export function Callout({ kind = 'info', children }: { kind?: CalloutKind; children: ReactNode }) {
  return (
    <div className={`callout callout--${kind}`}>
      <Icon name={CALLOUT_ICON[kind]} size={15} />
      <div>{children}</div>
    </div>
  )
}

/**
 * Внешняя ссылка: окно приложения сторонние страницы не открывает (ТЗ, Р-9),
 * основной процесс передаёт адрес системному браузеру.
 */
export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className="external-link" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  )
}

const STATUS_TITLE: Record<VariantStatus, string> = {
  approved: 'утверждён',
  draft: 'черновик',
  archived: 'архив'
}

/** Статус варианта (ФТ-05): ● утверждён, ○ черновик, архив. */
export function StatusPill({ status }: { status: VariantStatus }) {
  return (
    <span className={`pill pill--${status}`}>
      <span className="pill__dot" />
      {STATUS_TITLE[status]}
    </span>
  )
}

/** Цветная черта варианта на карте и в списках. */
export function LineSwatch({ color, dashed }: { color: string; dashed?: boolean }) {
  return <span className={`swatch${dashed ? ' swatch--dashed' : ''}`} style={{ color }} />
}

interface ModalProps {
  title: string
  description?: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  /** Слева в подвале — подсказка или состояние. */
  footerNote?: ReactNode
  width?: number
  /** Закрывать по Esc и щелчку по фону (по умолчанию да). */
  dismissible?: boolean
}

/** Модальное окно (макеты R2–R4, E5, X1). */
export function Modal({
  title,
  description,
  onClose,
  children,
  footer,
  footerNote,
  width = 480,
  dismissible = true
}: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    const dialog = dialogRef.current
    // Фокусируем поле ввода или действие, назначенное в окне по умолчанию.
    const field = dialog?.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), textarea')
    const initial = field ?? dialog?.querySelector<HTMLElement>('[data-initial-focus]:not([disabled])') ?? dialog
    initial?.focus()
  }, [])

  useEffect(() => {
    if (!dismissible) return
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onCloseRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [dismissible])

  return (
    <div
      className="modal-backdrop"
      onMouseDown={event => {
        if (dismissible && event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        style={{ width }}
      >
        <div className="modal__header">
          <div>
            <h2 className="modal__title">{title}</h2>
            {description !== undefined && <p className="modal__description">{description}</p>}
          </div>
          <IconButton icon="x" label="Закрыть" onClick={onClose} disabled={!dismissible} />
        </div>
        <div className="modal__body">{children}</div>
        {footer !== undefined && (
          <div className="modal__footer">
            <div className="modal__footer-note">{footerNote}</div>
            {footer}
          </div>
        )}
      </div>
    </div>
  )
}

/** Блок «загрузка / ошибка / пусто» внутри панели. */
export function EmptyState({ icon = 'info', children }: { icon?: IconName; children: ReactNode }) {
  return (
    <div className="empty-state">
      <Icon name={icon} size={18} />
      <div>{children}</div>
    </div>
  )
}
