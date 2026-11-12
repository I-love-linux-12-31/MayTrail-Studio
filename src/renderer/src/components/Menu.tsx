import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Icon, type IconName } from './Icon'

// Контекстное меню (макеты R1, E3, E4): пункты с иконкой и сочетанием клавиш,
// разделители, заголовок раздела, вложенное подменю.

export interface MenuItem {
  kind?: 'item'
  label: string
  icon?: IconName
  shortcut?: string
  danger?: boolean
  disabled?: boolean
  checked?: boolean
  onSelect?: () => void
  submenu?: MenuEntry[]
}

export type MenuEntry = MenuItem | { kind: 'separator' } | { kind: 'title'; label: string }

interface MenuProps {
  x: number
  y: number
  entries: MenuEntry[]
  onClose: () => void
}

const VIEWPORT_MARGIN = 8

/** Меню в точке (x, y) окна; закрывается щелчком мимо, Esc и после выбора пункта. */
export function Menu({ x, y, entries, onClose }: MenuProps) {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    function onPointerDown(event: MouseEvent): void {
      const target = event.target
      if (!(target instanceof Element) || target.closest('.menu') === null) onCloseRef.current()
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') onCloseRef.current()
    }
    function onBlur(): void {
      onCloseRef.current()
    }
    // Открывающий щелчок уже прошёл: подписка после него не закроет меню сразу.
    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onBlur)
    window.addEventListener('resize', onBlur)
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('resize', onBlur)
    }
  }, [])

  return createPortal(<MenuPanel x={x} y={y} entries={entries} onClose={onClose} autoFocus />, document.body)
}

interface MenuPanelProps extends MenuProps {
  autoFocus?: boolean
  /** Левый край родительского пункта: подменю, не влезающее справа, откроется слева от него. */
  flipX?: number
}

function MenuPanel({ x, y, entries, onClose, autoFocus, flipX }: MenuPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: x, top: y })
  const [openSubmenu, setOpenSubmenu] = useState<{ index: number; rect: DOMRect } | null>(null)

  // Меню не должно уходить за край окна.
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const { width, height } = panel.getBoundingClientRect()
    let left = x
    if (left + width > window.innerWidth - VIEWPORT_MARGIN) {
      left = flipX !== undefined ? flipX - width : window.innerWidth - VIEWPORT_MARGIN - width
    }
    const top = Math.min(y, window.innerHeight - VIEWPORT_MARGIN - height)
    setPosition({ left: Math.max(VIEWPORT_MARGIN, left), top: Math.max(VIEWPORT_MARGIN, top) })
    if (autoFocus) panel.querySelector<HTMLButtonElement>('.menu__item:not(:disabled)')?.focus()
  }, [x, y, flipX, autoFocus])

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    // Подменю вложено в DOM родителя: стрелки не должны листать оба списка.
    event.preventDefault()
    event.stopPropagation()
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>(':scope > .menu__item:not(:disabled)') ?? [])
    if (items.length === 0) return
    const current = items.indexOf(document.activeElement as HTMLButtonElement)
    const step = event.key === 'ArrowDown' ? 1 : -1
    items[(current + step + items.length) % items.length].focus()
  }

  return (
    <div
      ref={panelRef}
      className="menu"
      role="menu"
      style={{ left: position.left, top: position.top }}
      onKeyDown={onKeyDown}
      onContextMenu={event => event.preventDefault()}
    >
      {entries.map((entry, index) => {
        if (entry.kind === 'separator') return <div key={index} className="menu__separator" />
        if (entry.kind === 'title') {
          return (
            <div key={index} className="menu__title">
              {entry.label}
            </div>
          )
        }
        const hasSubmenu = entry.submenu !== undefined
        const classes = ['menu__item']
        if (entry.danger) classes.push('menu__item--danger')
        if (openSubmenu?.index === index) classes.push('menu__item--open')
        return (
          <button
            key={index}
            type="button"
            role="menuitem"
            className={classes.join(' ')}
            disabled={entry.disabled}
            onMouseEnter={event => {
              setOpenSubmenu(hasSubmenu ? { index, rect: event.currentTarget.getBoundingClientRect() } : null)
            }}
            onClick={event => {
              if (hasSubmenu) {
                setOpenSubmenu({ index, rect: event.currentTarget.getBoundingClientRect() })
                return
              }
              onClose()
              entry.onSelect?.()
            }}
          >
            <span className="menu__icon">{entry.icon !== undefined && <Icon name={entry.icon} size={15} />}</span>
            <span className="menu__label">{entry.label}</span>
            {entry.checked && <Icon name="check" size={15} className="menu__check" />}
            {entry.shortcut !== undefined && <span className="menu__shortcut">{entry.shortcut}</span>}
            {hasSubmenu && <Icon name="chevronRight" size={15} className="menu__chevron" />}
          </button>
        )
      })}
      {openSubmenu !== null && (
        <MenuPanel
          x={openSubmenu.rect.right + 4}
          y={openSubmenu.rect.top - 4}
          flipX={openSubmenu.rect.left - 4}
          entries={(entries[openSubmenu.index] as MenuItem).submenu ?? []}
          onClose={onClose}
        />
      )}
    </div>
  )
}

/** Состояние открытого меню: где и с какими пунктами. */
export interface MenuState {
  x: number
  y: number
  entries: MenuEntry[]
}

/** Хук для меню по правой кнопке или кнопке «…». */
export function useMenu(): {
  menu: MenuState | null
  openAt: (x: number, y: number, entries: MenuEntry[]) => void
  openBelow: (element: Element, entries: MenuEntry[]) => void
  close: () => void
} {
  const [menu, setMenu] = useState<MenuState | null>(null)
  return {
    menu,
    openAt: (x, y, entries) => setMenu({ x, y, entries }),
    openBelow: (element, entries) => {
      const rect = element.getBoundingClientRect()
      setMenu({ x: rect.left, y: rect.bottom + 4, entries })
    },
    close: () => setMenu(null)
  }
}
