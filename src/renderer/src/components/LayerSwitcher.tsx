import type { TileLayer } from '@shared/model'
import { TILE_LAYER_DEFS } from '@shared/tileLayers'

interface LayerSwitcherProps {
  active: TileLayer
  onSelect: (layer: TileLayer) => void
}

/**
 * Переключатель подложек (ФТ-01). Временный вид до утверждения макета
 * (ТЗ, раздел 6): список слоёв берётся из реестра TILE_LAYER_DEFS.
 */
export function LayerSwitcher({ active, onSelect }: LayerSwitcherProps) {
  return (
    <div className="layer-switcher" role="group" aria-label="Подложка карты">
      {TILE_LAYER_DEFS.map(def => (
        <button
          key={def.id}
          type="button"
          className={`layer-switcher__btn${def.id === active ? ' layer-switcher__btn--active' : ''}`}
          onClick={() => onSelect(def.id)}
        >
          {def.title}
        </button>
      ))}
    </div>
  )
}
