// Слой Leaflet, берущий тайлы через IPC у основного процесса (ФТ-01, ФТ-15):
// сначала дисковый кэш, при промахе — загрузка и запись в кэш. Сети в renderer
// нет вовсе (ТЗ, Р-9): байты превращаются в blob:-URL, которые разрешены CSP.
// Промах (офлайн, нет покрытия) показывается серой заглушкой «нет в кэше»
// (5.3 ТЗ); стабильно падающий по сети слой — сигнал onUnavailable для
// переключения на OpenStreetMap.

import * as L from 'leaflet'
import type { TileResult } from '@shared/ipc'
import type { TileLayerDef } from '@shared/tileLayers'

/** Подряд неудачных по сети тайлов, после которых слой считается недоступным. */
const NETWORK_ERROR_LIMIT = 6

export interface CachedTileLayerOptions extends L.TileLayerOptions {
  layerDef: TileLayerDef
  /** Слой стабильно не отвечает по сети — переключиться на OpenStreetMap (5.3 ТЗ). */
  onUnavailable?: () => void
}

export class CachedTileLayer extends L.TileLayer {
  private consecutiveErrors = 0
  private reportedUnavailable = false

  constructor(options: CachedTileLayerOptions) {
    // Шаблон URL не используется: createTile переопределён и ходит через IPC.
    super('', { ...options, crossOrigin: false, detectRetina: false })
  }

  // Важно: два параметра — по арности createTile Leaflet понимает, что тайл
  // асинхронный, и ждёт вызова done (GridLayer._addTile).
  createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
    const tile = document.createElement('div')
    tile.className = 'map-tile' // 'leaflet-tile' и размеры добавит GridLayer._initTile

    const { layerDef } = this.options as CachedTileLayerOptions
    window.maytrail
      .getTile(layerDef.id, coords.z, coords.x, coords.y)
      .then((result: TileResult) => {
        if (!tile.isConnected) return
        if (result.ok) {
          this.consecutiveErrors = 0
          if (!result.fromCache) this.reportedUnavailable = false
          const type = result.ext === 'jpg' ? 'image/jpeg' : 'image/png'
          // Копия в Uint8Array<ArrayBuffer>: Uint8Array<ArrayBufferLike> из
          // контракта IPC не подставляется в BlobPart напрямую.
          const url = URL.createObjectURL(new Blob([new Uint8Array(result.data)], { type }))
          const image = document.createElement('img')
          image.alt = ''
          image.draggable = false
          tile.setAttribute('data-blob-url', url)
          image.onload = () => done(undefined, tile)
          image.onerror = () => done(new Error(`Тайл ${layerDef.id} не удалось показать`), tile)
          image.src = url
          tile.appendChild(image)
          return
        }

        if (result.reason === 'network' && navigator.onLine) {
          tile.dataset.networkError = 'true'
          this.consecutiveErrors += 1
          if (this.consecutiveErrors >= NETWORK_ERROR_LIMIT) {
            this.reportUnavailable()
          }
        } else {
          this.consecutiveErrors = 0
        }
        tile.classList.add('map-tile--missing')
        done(undefined, tile)
      })
      .catch((error: unknown) => {
        // Ошибка IPC (некорректный запрос и т.п.) — как промах, но с ошибкой.
        tile.classList.add('map-tile--missing')
        done(error instanceof Error ? error : new Error(String(error)), tile)
      })

    return tile
  }

  onAdd(map: L.Map): this {
    this.on('load', this.checkVisibleTiles)
    this.on('tileunload', this.handleTileUnload)
    return super.onAdd(map)
  }

  onRemove(map: L.Map): this {
    this.off('load', this.checkVisibleTiles)
    super.onRemove(map)
    this.off('tileunload', this.handleTileUnload)
    return this
  }

  private reportUnavailable(): void {
    if (this.reportedUnavailable || !navigator.onLine) return
    this.reportedUnavailable = true
    const { onUnavailable } = this.options as CachedTileLayerOptions
    onUnavailable?.()
  }

  // Даже в маленьком окне все видимые тайлы могут ответить ошибкой до достижения порога.
  private checkVisibleTiles = (): void => {
    const tiles = this.getContainer()?.querySelectorAll<HTMLElement>('.map-tile')
    if (tiles?.length && Array.from(tiles).every(tile => tile.dataset.networkError))
      this.reportUnavailable()
  }

  /** blob:-URL живёт, пока тайл на карте; ушедший с экрана освобождаем. */
  private handleTileUnload = (event: L.TileEvent): void => {
    const url = event.tile.getAttribute('data-blob-url')
    if (url !== null) URL.revokeObjectURL(url)
  }
}
