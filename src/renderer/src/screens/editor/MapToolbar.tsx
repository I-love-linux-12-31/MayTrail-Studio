import { useEffect } from 'react'
import { Icon, type IconName } from '../../components/Icon'

// Панель инструментов над картой (макеты E1–E9, C1): выбор, линия, точка,
// узел, разделение, привязка, сдвиг; отмена и повтор.

export type ToolId = 'select' | 'line' | 'point' | 'node' | 'split' | 'snap' | 'move'

export const TOOLS: Record<ToolId, { icon: IconName; label: string; key: string; hint: string }> = {
  select: { icon: 'mousePointer', label: 'Выбор', key: 'V', hint: '' },
  line: {
    icon: 'pencil',
    label: 'Линия',
    key: 'D',
    hint: 'Щелчок — точка · двойной щелчок или Enter — завершить · Esc — отмена'
  },
  point: { icon: 'circleDot', label: 'Точка', key: 'P', hint: 'Щелчок по участку — вставить точку · Esc — отмена' },
  node: { icon: 'gitFork', label: 'Узел', key: 'N', hint: 'Щелчок по линии или узлу — начать ответвление' },
  split: { icon: 'scissors', label: 'Разделить участок', key: 'S', hint: 'Щелчок по участку — разделить · Esc — отмена' },
  snap: {
    icon: 'magnet',
    label: 'Привязать к тропам',
    key: 'M',
    hint: 'Наведите на тропу · щелчок — привязать · Esc — отмена'
  },
  move: { icon: 'move', label: 'Сдвиг', key: 'G', hint: 'Перетащите участок или узел · Shift — узел по оси · Esc — отмена' }
}

interface MapToolbarProps {
  tools: ToolId[]
  magneticLine?: boolean
  onToggleTrailSnap?: () => void
  active: ToolId
  snapDisabledReason?: string
  onSelect: (tool: ToolId) => void
  onUndo: () => void
  onVariantShortcut?: (shortcut: string, target: EventTarget | null) => boolean
  onSelectAll?: () => void
  onDeleteSegment?: () => void
  onRedo: () => void
  canUndo: boolean
  canRedo: boolean
}

export function MapToolbar({ tools, magneticLine, onToggleTrailSnap, active, snapDisabledReason, onSelect, onUndo, onRedo, onSelectAll, onVariantShortcut, onDeleteSegment, canUndo, canRedo }: MapToolbarProps) {
  // Горячие клавиши инструментов — когда фокус не в поле ввода.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.isComposing || event.altKey || isTyping(event.target) || document.querySelector('[aria-modal="true"]')) return
      if (onVariantShortcut && !event.shiftKey) {
        const shortcuts: Record<string, string> = event.ctrlKey || event.metaKey
          ? { KeyD: 'Ctrl+D', KeyE: 'Ctrl+E' } : { F2: 'F2', KeyH: 'H' }
        const shortcut = shortcuts[event.code]
        if (shortcut && (event.repeat || onVariantShortcut(shortcut, event.target))) {
          event.preventDefault()
          return
        }
      }
      if (document.querySelector('[role="menu"]')) return
      if (event.ctrlKey || event.metaKey) {
        if (event.code === 'KeyA' && !event.shiftKey && onSelectAll) {
          event.preventDefault()
          if (!event.repeat) onSelectAll()
          return
        }
        const undo = event.code === 'KeyZ' && !event.shiftKey
        const redo = event.code === 'KeyY' || (event.code === 'KeyZ' && event.shiftKey)
        if ((undo && canUndo) || (redo && canRedo)) {
          event.preventDefault()
          if (!event.repeat) (undo ? onUndo : onRedo)()
        }
        return
      }
      if (event.code === 'KeyF' && !event.shiftKey && !event.isComposing && !event.defaultPrevented && onToggleTrailSnap) {
        event.preventDefault()
        if (!event.repeat) onToggleTrailSnap()
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (!onDeleteSegment || event.defaultPrevented || event.shiftKey || event.isComposing) return
        if (event.target instanceof Element && event.target.closest('.vertex-handle, .node-marker, .variant-row')) return
        event.preventDefault()
        if (!event.repeat) onDeleteSegment()
        return
      }
      const tool = tools.find(id => TOOLS[id].key === event.key.toUpperCase() || TOOLS[id].key === codeLetter(event.code))
      if (tool !== undefined && !(tool === 'snap' && snapDisabledReason)) {
        event.preventDefault()
        onSelect(tool)
      } else if (event.key === 'Escape' && active !== 'select') {
        onSelect('select')
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [tools, active, onToggleTrailSnap, snapDisabledReason, onSelect, canUndo, canRedo, onUndo, onRedo, onSelectAll, onVariantShortcut, onDeleteSegment])

  return (
    <div className="map-toolbar" role="toolbar" aria-label="Инструменты">
      {tools.map(id => {
        const tool = TOOLS[id]
        return (
          <button
            key={id}
            type="button"
            className={`tool${active === id ? ' tool--active' : ''}`}
            aria-pressed={active === id}
            aria-label={`${tool.label} (${tool.key})`}
            disabled={id === 'snap' && !!snapDisabledReason}
            title={id === 'snap' ? snapDisabledReason : undefined}
            data-tip={(id === 'snap' && snapDisabledReason) || `${tool.label}  ${tool.key}`}
            onClick={() => onSelect(id)}
          >
            <Icon name={tool.icon} size={16} />
            {id === 'line' && magneticLine && <span className="tool__magnet"><Icon name="magnet" size={10} /></span>}
          </button>
        )
      })}
      <span className="map-toolbar__divider" />
      <button type="button" className="tool" data-tip="Отменить  Ctrl+Z" aria-label="Отменить" disabled={!canUndo} onClick={onUndo}>
        <Icon name="undo" size={16} />
      </button>
      <button type="button" className="tool" data-tip="Повторить  Ctrl+Y" aria-label="Повторить" disabled={!canRedo} onClick={onRedo}>
        <Icon name="redo" size={16} />
      </button>
    </div>
  )
}

/** Буква клавиши независимо от раскладки: KeyD → «D» (на русской раскладке key = «в»). */
function codeLetter(code: string): string {
  return code.startsWith('Key') ? code.slice(3) : ''
}

export function isTyping(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  if (!element) return false
  return element.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(element.tagName)
}
