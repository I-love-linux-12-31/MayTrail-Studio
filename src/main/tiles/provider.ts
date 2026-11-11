// Абстрактный доступ к тайлам подложек (ФТ-01, ФТ-15). Потребитель (сервис
// тайлов и IPC) не знает, откуда пришёл тайл: из кэша на диске, по HTTPS от
// OpenStreetMap/Google/Яндекса или от будущего источника вроде офлайн-пака.
// Новый провайдер — реализация TileProvider и одна строка в списке
// провайдеров TileService (см. tileService.ts).

import type { TileLayer } from '@shared/model'

/** Координаты запрашиваемого тайла. */
export interface TileRequest {
  layer: TileLayer
  z: number
  x: number
  y: number
}

/** Байты тайла и формат (расширение файла в кэше, тип blob в renderer). */
export interface TilePayload {
  data: Buffer
  ext: string
}

/**
 * Источник тайлов. null — тайла у провайдера нет (промах): не ошибка,
 * а указание сервису спросить следующий провайдер. Сетевые сбои провайдер
 * сообщает исключением RemoteTileError.
 */
export interface TileProvider {
  /** Идентификатор для диагностики. */
  readonly id: string
  /** Слои, которые умеет отдавать провайдер. */
  readonly layers: readonly TileLayer[]
  getTile(request: TileRequest): Promise<TilePayload | null>
}

/** Сбой сети у удалённого провайдера: нет интернета, таймаут, 5xx (5.3 ТЗ). */
export class RemoteTileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RemoteTileError'
  }
}
